// Git-backed views for the diff viewer (DESIGN §6.10; plan P12-08): committed (on agent branches, not yet integrated),
// merged (on integrated, today), reverted; one commit's diff for a file; a file at a ref; and blame with the agent and
// task of every line (from the §17.3 commit trailers). Uncommitted changes stay live from tool results in the TUI —
// nothing here is reconstructed from model text. Owner: apps/daemon.
import { gitRaw, INTEGRATED, listWorktrees, tryRevParse } from "@agileforge/gitops";
import type { ProjectHub } from "@agileforge/orchestrator";
import type { HttpRouter } from "./http.ts";
import { fail, json } from "./http.ts";

export interface DiffEntry {
  state: "committed" | "merged" | "reverted";
  sha: string;
  path: string;
  added: number;
  removed: number;
  agentId: string | null;
  taskId: string | null;
  subject: string;
  ts: number;
}

const SAFE_PATH = /^[\w./@+-][\w ./@+-]*$/;
const SAFE_REF = /^[\w./@^~-]+$/;

/** `git log --numstat` over a range → one entry per (commit, file). */
function logEntries(repo: string, range: string[], state: DiffEntry["state"], since?: number): DiffEntry[] {
  const SEP = "\u001e";
  const args = ["log", ...range, `--format=${SEP}%H%x1f%ct%x1f%s%x1f%B%x1f`, "--numstat", "--no-renames"];
  if (since) args.splice(1, 0, `--since=${Math.floor(since / 1000)}`);
  const r = gitRaw(repo, args);
  if (r.code !== 0) return [];
  const out: DiffEntry[] = [];
  for (const block of r.out.split(SEP).filter((b) => b.trim())) {
    const [sha, ct, subject, body, stats = ""] = block.split("\u001f");
    const agentId = /^Agent:\s*(\S+)/m.exec(body ?? "")?.[1] ?? null;
    const taskId = /^Task:\s*(T-\d+)/m.exec(body ?? "")?.[1] ?? null;
    for (const line of stats.split(/\r?\n/).filter((l) => /^\d+|^-/.test(l.trim()))) {
      const [a, d, path] = line.trim().split("\t");
      if (!path) continue;
      out.push({
        state,
        sha: sha!.trim(),
        path,
        added: Number(a) || 0,
        removed: Number(d) || 0,
        agentId,
        taskId,
        subject: subject ?? "",
        ts: Number(ct) * 1000,
      });
    }
  }
  return out;
}

export function diffEntries(repo: string, state: DiffEntry["state"], now = Date.now(), all = false): DiffEntry[] {
  if (!tryRevParse(repo, INTEGRATED)) return [];
  if (state === "merged") {
    if (all) return logEntries(repo, ["--max-count=500", INTEGRATED], "merged");
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    return logEntries(repo, [INTEGRATED], "merged", midnight.getTime());
  }
  if (state === "reverted")
    return logEntries(repo, [INTEGRATED, "--grep=^Revert", "--grep=This reverts commit"], "reverted");
  // committed: on an agent branch, not on integrated yet
  const out: DiffEntry[] = [];
  for (const w of listWorktrees(repo)) {
    if (w.main || !w.branch || w.branch.startsWith("af/qa") || w.branch === "af/verify") continue;
    out.push(...logEntries(repo, [`${INTEGRATED}..${w.branch}`], "committed"));
  }
  return out.sort((a, b) => b.ts - a.ts);
}

export interface BlameLine {
  line: number;
  text: string;
  sha: string;
  agentId: string | null;
  taskId: string | null;
}

/** Blame at a ref, each line attributed to its commit's Agent:/Task: trailers. */
export function blame(repo: string, ref: string, path: string): BlameLine[] {
  const r = gitRaw(repo, ["blame", "--line-porcelain", ref, "--", path]);
  if (r.code !== 0) return [];
  const trailers = new Map<string, { agentId: string | null; taskId: string | null }>();
  const meta = (sha: string) => {
    let m = trailers.get(sha);
    if (!m) {
      const body = gitRaw(repo, ["show", "-s", "--format=%B", sha]).out;
      m = { agentId: /^Agent:\s*(\S+)/m.exec(body)?.[1] ?? null, taskId: /^Task:\s*(T-\d+)/m.exec(body)?.[1] ?? null };
      trailers.set(sha, m);
    }
    return m;
  };
  const out: BlameLine[] = [];
  let sha = "";
  let line = 0;
  for (const l of r.out.split(/\r?\n/)) {
    const head = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l);
    if (head) {
      sha = head[1]!;
      line = Number(head[2]);
    } else if (l.startsWith("\t")) out.push({ line, text: l.slice(1), sha, ...meta(sha) });
  }
  return out;
}

export function diffsRoutes(r: HttpRouter, deps: { hub: ProjectHub }): void {
  const repoOf = (id: string) => deps.hub.get(id).project.repo_path;

  r.get("/projects/:id/diffs", (_q, p, url) => {
    const state = (url.searchParams.get("state") ?? "merged") as DiffEntry["state"];
    if (!["committed", "merged", "reverted"].includes(state))
      return fail(400, "bad_request", "state: committed|merged|reverted");
    return json({ entries: diffEntries(repoOf(p.id!), state, Date.now(), url.searchParams.has("all")) });
  });

  // Every file of the integrated branch (a file tree to browse).
  r.get("/projects/:id/files", (_q, p) => {
    const repo = repoOf(p.id!);
    const sha = tryRevParse(repo, INTEGRATED);
    if (!sha) return json({ sha: null, files: [] });
    const g = gitRaw(repo, ["ls-tree", "-r", "-z", "--name-only", sha]);
    return json({ sha, files: g.out.split("\0").filter(Boolean).slice(0, 20_000) });
  });

  r.get("/projects/:id/diff", (_q, p, url) => {
    const sha = url.searchParams.get("sha") ?? "";
    const path = url.searchParams.get("path") ?? "";
    if (!/^[0-9a-f]{7,40}$/.test(sha) || !SAFE_PATH.test(path) || path.includes(".."))
      return fail(400, "bad_request", "sha and path required");
    const g = gitRaw(repoOf(p.id!), ["show", "--format=", sha, "--", path]);
    return g.code === 0 ? json({ diff: g.out }) : fail(404, "not_found", "no such commit/file");
  });

  r.get("/projects/:id/file", (_q, p, url) => {
    const ref = url.searchParams.get("ref") ?? INTEGRATED;
    const path = url.searchParams.get("path") ?? "";
    if (!SAFE_REF.test(ref) || !SAFE_PATH.test(path) || path.includes(".."))
      return fail(400, "bad_request", "ref and path required");
    const g = gitRaw(repoOf(p.id!), ["show", `${ref}:${path}`]);
    return g.code === 0
      ? json({ ref, path, text: g.out.slice(0, 400_000) })
      : fail(404, "not_found", `${path} not at ${ref}`);
  });

  r.get("/projects/:id/blame", (_q, p, url) => {
    const ref = url.searchParams.get("ref") ?? INTEGRATED;
    const path = url.searchParams.get("path") ?? "";
    if (!SAFE_REF.test(ref) || !SAFE_PATH.test(path) || path.includes(".."))
      return fail(400, "bad_request", "ref and path required");
    return json({ ref, path, lines: blame(repoOf(p.id!), ref, path) });
  });
}
