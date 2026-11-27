// `shell` tool with auto-backgrounding: a command still running after ~5 s returns a job handle instead of
// blocking the agent (so `npm install` or a dev server never freezes it). `shell_status` / `shell_kill` manage jobs.
// Adapted from deepseek-ai/dsh-superagent-prototype@8c32a9dc5d:src/executor/background.ts — its per-session job
// registry (id, owner, status, label), bounded waits (`until`) and kill-on-stop, without the cordis service layer.
import type { ShellProcess, ShellResult } from "@agileforge/kernel";
import { newId } from "@agileforge/shared";
import { z } from "zod";
import { capTail, spill } from "./truncate.ts";
import { defineTool, type ToolContext, type ToolResult } from "./types.ts";

export const AUTO_BACKGROUND_MS = 5000;

interface Job {
  id: string;
  owner: string;
  label: string;
  proc: ShellProcess;
  output: string;
  status: "running" | "exited";
  result?: ShellResult;
  startedAt: number;
}

const jobs = new Map<string, Job>();

/** `work`, or false once `signal` aborts or `ms` pass first (dsh `until`). */
export function until<T>(work: Promise<T>, signal?: AbortSignal, ms?: number): Promise<T | false> {
  if (signal?.aborted) return Promise.resolve(false);
  let stop!: () => void;
  const stopped = new Promise<false>((resolve) => {
    stop = () => resolve(false);
  });
  signal?.addEventListener("abort", stop, { once: true });
  const timer = ms === undefined ? undefined : setTimeout(stop, ms);
  return Promise.race([work, stopped]).finally(() => {
    signal?.removeEventListener("abort", stop);
    clearTimeout(timer);
  });
}

function summarize(ctx: ToolContext, label: string, r: ShellResult, output: string): ToolResult {
  const cap = capTail(output);
  const spilled = cap.truncated ? spill(ctx.spillDir, output, "shell") : undefined;
  const head = r.timedOut ? "timed out" : `exit ${r.exitCode}`;
  return {
    content: `${head} · ${r.durationMs}ms\n${cap.text}${spilled ? `\n… output truncated; full log: ${spilled}` : ""}`,
    isError: r.exitCode !== 0,
    details: { exitCode: r.exitCode, command: label, ...(spilled ? { spilled } : {}) },
  };
}

export const shellTool = defineTool({
  name: "shell",
  description: `Run a shell command in the workspace. If it is still running after ${AUTO_BACKGROUND_MS / 1000}s it continues in the background and you get a job id; check it with shell_status. Output is capped; long output is saved to a file.`,
  args: z.object({
    command: z.string().min(1),
    timeoutSec: z.number().int().min(1).max(3600).default(600),
    background: z.boolean().default(false).describe("start in the background immediately (servers, watchers)"),
  }),
  mutates: true,
  async run(a, ctx) {
    const job: Job = {
      id: newId("job"),
      owner: ctx.agentId,
      label: a.command,
      output: "",
      status: "running",
      startedAt: Date.now(),
      proc: (ctx.shell ?? ctx.sandbox).spawn(a.command, {
        cwd: ctx.root,
        timeoutMs: a.timeoutSec * 1000,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        onOutput: (chunk, stream) => {
          job.output = (job.output + chunk).slice(-1_000_000);
          ctx.onOutput?.(chunk, stream);
        },
      }),
    };
    jobs.set(job.id, job);
    job.proc.exited.then((r) => {
      job.status = "exited";
      job.result = r;
    });
    const r = await until(job.proc.exited, ctx.signal, a.background ? 0 : AUTO_BACKGROUND_MS);
    if (r) {
      jobs.delete(job.id);
      return summarize(ctx, a.command, r, job.output);
    }
    const tail = capTail(job.output, 20).text;
    return {
      content: `still running in the background as ${job.id}. Use shell_status to check it.${tail ? `\nlast output:\n${tail}` : ""}`,
      details: { handle: job.id, command: a.command },
    };
  },
});

export const shellStatusTool = defineTool({
  name: "shell_status",
  description: "Check (and optionally wait for) a background shell job started by `shell`.",
  args: z.object({ id: z.string(), waitSec: z.number().int().min(0).max(600).default(0) }),
  mutates: false,
  async run(a, ctx) {
    const job = jobs.get(a.id);
    if (!job || job.owner !== ctx.agentId) return { content: `no such job: ${a.id}`, isError: true };
    if (job.status === "running" && a.waitSec > 0) await until(job.proc.exited, ctx.signal, a.waitSec * 1000);
    if (job.status === "exited" && job.result) {
      jobs.delete(job.id);
      return summarize(ctx, job.label, job.result, job.output);
    }
    return {
      content: `running for ${Math.round((Date.now() - job.startedAt) / 1000)}s\n${capTail(job.output, 40).text}`,
      details: { handle: job.id },
    };
  },
});

export const shellKillTool = defineTool({
  name: "shell_kill",
  description: "Stop a background shell job.",
  args: z.object({ id: z.string() }),
  mutates: true,
  async run(a, ctx) {
    const job = jobs.get(a.id);
    if (!job || job.owner !== ctx.agentId) return { content: `no such job: ${a.id}`, isError: true };
    job.proc.kill("SIGTERM");
    await until(job.proc.exited, undefined, 10_000);
    jobs.delete(job.id);
    return { content: `stopped ${a.id}` };
  },
});

/** Kills every job an agent owns (task end, pause, worker shutdown). */
export async function killJobsOf(owner: string): Promise<number> {
  const mine = [...jobs.values()].filter((j) => j.owner === owner && j.status === "running");
  for (const j of mine) j.proc.kill("SIGTERM");
  await Promise.all(mine.map((j) => until(j.proc.exited, undefined, 10_000)));
  for (const j of mine) jobs.delete(j.id);
  return mine.length;
}

export const runningJobs = (owner: string) =>
  [...jobs.values()]
    .filter((j) => j.owner === owner && j.status === "running")
    .map((j) => ({ id: j.id, label: j.label }));
