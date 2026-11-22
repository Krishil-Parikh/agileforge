// Code graph build (TA §12.4 steps 1–3, plan P7-04/P7-05).
// Graphify first: `graphify extract <repo> --code-only` (code parsed locally, no key needed), outputs copied to
// .team-memory/graph/. If the installed Graphify has no headless build command (older CLIs only ship `query`),
// or it fails, AgileForge builds the same graph with its tree-sitter extractor and reports degraded `no_graphify`.
// Incremental: after merges only changed files are re-extracted (Graphify `update`; tree-sitter re-parses changed
// files and splices them into the existing graph).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CodeGraph, type GraphJson, parseGraph } from "@agileforge/memory";
import { repoFiles } from "./files.ts";
import { CODE_EXTENSIONS, extractGraph } from "./treesitter.ts";

export interface GraphifyProbe {
  available: boolean;
  command: string | null;
  mcp: string | null;
  reason?: string;
}

let cached: GraphifyProbe | undefined;

export function probeGraphify(refresh = false): GraphifyProbe {
  if (cached && !refresh) return cached;
  const cmd = Bun.which("graphify");
  if (!cmd) {
    cached = {
      available: false,
      command: null,
      mcp: null,
      reason: "graphify not on PATH (uv tool install graphifyy)",
    };
    return cached;
  }
  const help = Bun.spawnSync([cmd, "--help"], { stdout: "pipe", stderr: "pipe" });
  const text = `${help.stdout.toString()}${help.stderr.toString()}`;
  const headless = /^\s+extract\b/m.test(text);
  cached = {
    available: headless,
    command: cmd,
    mcp: Bun.which("graphify-mcp"),
    ...(headless
      ? {}
      : { reason: "installed graphify has no headless `extract` command (upgrade: uv tool upgrade graphifyy)" }),
  };
  return cached;
}

export interface GraphBuild {
  producer: "graphify" | "tree-sitter";
  graph: CodeGraph;
  path: string;
  degraded: boolean;
  reason?: string;
  incremental: boolean;
}

export const graphDir = (repo: string) => join(repo, ".team-memory", "graph");
export const graphPath = (repo: string) => join(graphDir(repo), "graph.json");

function runGraphify(repo: string, p: GraphifyProbe, incremental: boolean): GraphJson | null {
  const args =
    incremental && existsSync(join(repo, "graphify-out", "graph.json"))
      ? ["update", "."]
      : ["extract", ".", "--code-only", "--no-viz"];
  const r = Bun.spawnSync([p.command!, ...args], {
    cwd: repo,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GRAPHIFY_QUERY_LOG_DISABLE: "1" },
  });
  const out = join(repo, "graphify-out", "graph.json");
  if (r.exitCode !== 0 || !existsSync(out)) return null;
  mkdirSync(graphDir(repo), { recursive: true });
  const report = join(repo, "graphify-out", "GRAPH_REPORT.md");
  if (existsSync(report)) copyFileSync(report, join(graphDir(repo), "GRAPH_REPORT.md"));
  return { ...parseGraph(JSON.parse(readFileSync(out, "utf8"))), producer: "graphify" };
}

/** GRAPH_REPORT.md for the tree-sitter graph: sizes, communities, most-connected symbols. */
export function graphReport(g: CodeGraph): string {
  const deg = new Map<string, number>();
  for (const e of g.json.links) {
    deg.set(e.source, (deg.get(e.source) ?? 0) + 1);
    deg.set(e.target, (deg.get(e.target) ?? 0) + 1);
  }
  const hubs = [...deg]
    .filter(([id]) => g.nodes.get(id)?.kind !== "file")
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15);
  const comm = new Map<string, number>();
  for (const n of g.nodes.values())
    if (n.kind === "file") comm.set(String(n.community ?? "."), (comm.get(String(n.community ?? ".")) ?? 0) + 1);
  const s = g.size;
  return [
    "---\nid: graph-report\ntype: graph\nprovenance: ast_extracted\n---",
    "# Code graph report",
    "",
    `Producer: ${g.json.producer}. ${s.files} files · ${s.nodes} nodes · ${s.edges} edges · ${comm.size} communities.`,
    "",
    "## Most-connected symbols",
    ...hubs.map(([id, d]) => {
      const n = g.nodes.get(id)!;
      return `- \`${n.label}\` (${n.kind}, ${n.file}${n.line ? `:${n.line}` : ""}) — ${d} edges`;
    }),
    "",
    "## Communities (by directory)",
    ...[...comm]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([c, n]) => `- \`${c}\` — ${n} files`),
    "",
  ].join("\n");
}

/** Splice re-extracted files into an existing graph (tree-sitter incremental path). */
function splice(old: GraphJson, fresh: GraphJson, changed: Set<string>): GraphJson {
  const keep = old.nodes.filter((n) => !n.file || !changed.has(n.file));
  const ids = new Set([...keep.map((n) => n.id), ...fresh.nodes.map((n) => n.id)]);
  const links = [...old.links, ...fresh.links].filter((e) => ids.has(e.source) && ids.has(e.target));
  const seen = new Set<string>();
  return {
    producer: "tree-sitter",
    nodes: [...keep, ...fresh.nodes],
    links: links.filter((e) => {
      const k = `${e.source}|${e.relation}|${e.target}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }),
  };
}

export async function buildGraph(
  repo: string,
  opts: { changedFiles?: string[]; forceFallback?: boolean; onProgress?: (done: number, total: number) => void } = {},
): Promise<GraphBuild> {
  const incremental = !!opts.changedFiles && existsSync(graphPath(repo));
  const p = opts.forceFallback
    ? { available: false, command: null, mcp: null, reason: "fallback forced" }
    : probeGraphify();
  let json: GraphJson | null = null;
  let reason = p.reason;
  if (p.available) {
    json = runGraphify(repo, p, incremental);
    if (!json) reason = "graphify extract failed; used tree-sitter";
  }
  const producer = json ? "graphify" : "tree-sitter";
  if (!json) {
    if (incremental) {
      const changed = new Set(opts.changedFiles!.filter((f) => CODE_EXTENSIONS.has(f.slice(f.lastIndexOf(".")))));
      const old = parseGraph(JSON.parse(readFileSync(graphPath(repo), "utf8")));
      const present = repoFiles(repo);
      const fresh = await extractGraph(
        repo,
        [...changed].filter((f) => present.includes(f)),
        opts,
      );
      json = splice(old, fresh, changed);
    } else json = await extractGraph(repo, repoFiles(repo), opts);
  }
  mkdirSync(graphDir(repo), { recursive: true });
  writeFileSync(graphPath(repo), JSON.stringify(json));
  const graph = new CodeGraph(json);
  if (producer === "tree-sitter") writeFileSync(join(graphDir(repo), "GRAPH_REPORT.md"), graphReport(graph));
  return {
    producer,
    graph,
    path: graphPath(repo),
    degraded: producer !== "graphify",
    ...(reason ? { reason } : {}),
    incremental,
  };
}
