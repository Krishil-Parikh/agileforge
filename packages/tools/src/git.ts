// git_status / git_diff / git_commit. No push, no merge: the daemon's integrator merges (TA §9.3, §22.5).
// Commits carry the §17.3 trailers so the RTM can be rebuilt from git alone.
import { z } from "zod";
import { newDiagnosticsGate } from "./lsp/gate.ts";
import { capTail } from "./truncate.ts";
import { defineTool, type ToolContext, ToolError } from "./types.ts";

export function git(ctx: Pick<ToolContext, "root">, args: string[]): { code: number; out: string; err: string } {
  const p = Bun.spawnSync(["git", ...args], { cwd: ctx.root, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() };
}

export const gitStatusTool = defineTool({
  name: "git_status",
  description: "Show the worktree's branch and changed files.",
  args: z.object({}),
  mutates: false,
  async run(_a, ctx) {
    const r = git(ctx, ["status", "--short", "--branch"]);
    if (r.code) throw new ToolError(r.err);
    return { content: r.out.trim() || "clean" };
  },
});

export const gitDiffTool = defineTool({
  name: "git_diff",
  description: "Show the diff of uncommitted changes (or `staged`, or against a ref).",
  args: z.object({ ref: z.string().optional(), staged: z.boolean().default(false), path: z.string().optional() }),
  mutates: false,
  async run(a, ctx) {
    const args = [
      "diff",
      ...(a.staged ? ["--staged"] : []),
      ...(a.ref ? [a.ref] : []),
      ...(a.path ? ["--", a.path] : []),
    ];
    const r = git(ctx, args);
    if (r.code) throw new ToolError(r.err);
    return { content: capTail(r.out, 400, 40_000).text || "(no changes)", details: { unifiedDiff: r.out } };
  },
});

export interface CommitTrailers {
  agent: string;
  task?: string;
  reqs?: string[];
  contract?: string;
}

export function commitMessage(type: string, summary: string, t: CommitTrailers, body = ""): string {
  const scope = t.task ? `(${t.task})` : "";
  const lines = [`${type}${scope}: ${summary}`, ""];
  if (body.trim()) lines.push(body.trim(), "");
  lines.push(`Agent: ${t.agent}`);
  if (t.task) lines.push(`Task: ${t.task}`);
  if (t.reqs?.length) lines.push(`Reqs: ${t.reqs.join(", ")}`);
  if (t.contract) lines.push(`Contract: ${t.contract}`);
  return lines.join("\n");
}

export const gitCommitTool = defineTool({
  name: "git_commit",
  description:
    "Stage all changes in the worktree and commit them with a conventional message. Trailers (Agent, Task, Reqs) are added automatically.",
  args: z.object({
    type: z.enum(["feat", "fix", "refactor", "test", "docs", "chore", "perf"]).default("feat"),
    summary: z.string().min(3).max(100),
    body: z.string().default(""),
    reqs: z.array(z.string()).default([]),
  }),
  mutates: true,
  async run(a, ctx) {
    if (git(ctx, ["add", "-A"]).code) throw new ToolError("git add failed");
    if (!git(ctx, ["diff", "--staged", "--quiet"]).code) return { content: "nothing to commit", isError: true };
    // TA §8.3: no commit may add language-server errors (compared with each file's HEAD version).
    const gate = await newDiagnosticsGate(ctx.root, (args) => git(ctx, args));
    if (!gate.ok)
      return {
        content: `commit refused: ${gate.newErrors.length} new error diagnostic(s). Fix them first:\n${gate.newErrors.slice(0, 30).join("\n")}`,
        isError: true,
        details: { newDiagnostics: gate.newErrors },
      };
    const msg = commitMessage(
      a.type,
      a.summary,
      { agent: ctx.agentId, ...(ctx.taskId ? { task: ctx.taskId } : {}), reqs: a.reqs },
      a.body,
    );
    const r = git(ctx, [
      "-c",
      `user.name=${ctx.agentId}`,
      "-c",
      `user.email=${ctx.agentId}@agileforge.local`,
      "commit",
      "-q",
      "-m",
      msg,
    ]);
    if (r.code) throw new ToolError(r.err || r.out);
    const sha = git(ctx, ["rev-parse", "HEAD"]).out.trim();
    const note = gate.degraded.length ? ` (diagnostics not checked: ${gate.degraded.join(", ")})` : "";
    return { content: `committed ${sha.slice(0, 7)} ${a.type}: ${a.summary}${note}`, details: { sha, lsp: gate } };
  },
});
