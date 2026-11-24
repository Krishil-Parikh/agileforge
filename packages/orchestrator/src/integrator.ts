// The integrator (TA Â§17.2): a daemon service, not an LLM. One merge at a time. QA tests the candidate before
// `integrated` moves, so `integrated` is always green.
import { join } from "node:path";
import {
  addWorktree,
  changedFiles,
  createCandidate,
  deleteBranch,
  fastForward,
  INTEGRATED,
  MergeQueue,
  probeMerge,
  removeWorktree,
  revParse,
} from "@agileforge/gitops";
import {
  type AcceptanceCheck,
  type CandidateReport,
  type ContractCheck,
  runCandidateQa,
  type TestRun,
} from "@agileforge/qa";
import { newId } from "@agileforge/shared";
import { takeCheckpoint } from "./checkpoint-service.ts";
import type { ProjectRuntime } from "./hub.ts";

/** Called after every merge into integrated (e.g. the post-merge memory/graph refresh, TA Â§12.4). */
export const mergeListeners = new Set<(rt: ProjectRuntime, changedFiles: string[]) => unknown>();

export type MergeOutcome =
  | { status: "merged"; integratedSha: string; qa: TestRun }
  | { status: "conflict"; files: string[] }
  | { status: "qa_failed"; qa: TestRun };

let candidateCounter = 0;
let chain: Promise<unknown> = Promise.resolve();

// One queue per project so the Git screen (P9-17) can show the live merge order; the serial() lock runs it.
const queues = new Map<string, MergeQueue>();
export const mergeQueue = (projectId: string): MergeQueue => {
  let q = queues.get(projectId);
  if (!q) {
    q = new MergeQueue();
    queues.set(projectId, q);
  }
  return q;
};

/** Serialises merges across the daemon (single merge queue). */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

export function requestMerge(
  rt: ProjectRuntime,
  args: {
    taskId: string;
    branch: string;
    agentId: string;
    testCommand?: string;
    acceptance?: AcceptanceCheck[];
    contracts?: ContractCheck[];
  },
): Promise<MergeOutcome> {
  const q = mergeQueue(rt.id);
  q.enqueue({ taskId: args.taskId, branch: args.branch, agentId: args.agentId, queuedAt: Date.now() });
  return serial(async () => {
    q.begin();
    const repo = rt.project.repo_path;
    const head = revParse(repo, args.branch);
    rt.tx(() =>
      rt.emit({
        type: "git.merge_requested",
        agentId: args.agentId,
        taskId: args.taskId,
        payload: { taskId: args.taskId, headSha: head },
      }),
    );
    const probe = probeMerge(repo, INTEGRATED, args.branch);
    if (!probe.clean) {
      q.finish(true); // reopen: back of the queue for a rebase/debugging pass
      rt.tx(() =>
        rt.emit({
          type: "git.conflict",
          taskId: args.taskId,
          payload: { taskId: args.taskId, files: probe.conflicts },
        }),
      );
      return { status: "conflict", files: probe.conflicts };
    }
    const base = revParse(repo, INTEGRATED);
    const candidate = `af/qa/candidate-${String(++candidateCounter).padStart(4, "0")}-${args.taskId}`;
    const sha = createCandidate(repo, INTEGRATED, args.branch, candidate, `merge ${args.taskId} into integrated`);
    const wt = join(repo, ".agileforge", "worktrees", `qa-${args.taskId}`);
    addWorktree(repo, wt, candidate, sha);
    const runId = newId("qa");
    rt.tx(() => rt.emit({ type: "qa.run_started", taskId: args.taskId, payload: { runId, target: candidate } }));
    // P9-07: the full suite plus acceptance (REQ→test) and contract checks run on the candidate.
    let report: CandidateReport;
    try {
      report = await runCandidateQa(wt, {
        ...(args.testCommand ? { override: args.testCommand } : {}),
        ...(args.acceptance?.length ? { acceptance: args.acceptance } : {}),
        ...(args.contracts?.length ? { contracts: args.contracts } : {}),
      });
    } finally {
      removeWorktree(repo, wt);
    }
    const qa = report.run;
    rt.tx(() => {
      for (const t of qa.tests.slice(0, 500)) {
        rt.emit({
          type: "qa.test_result",
          taskId: args.taskId,
          payload: { runId, testId: t.id, status: t.status, ...(t.message ? { message: t.message } : {}) },
        });
      }
      for (const r of report.results)
        if (r.kind !== "suite")
          rt.emit({
            type: "qa.test_result",
            taskId: args.taskId,
            payload: {
              runId,
              testId: `${r.kind}:${r.name}`,
              status: r.ok ? "passed" : "failed",
              ...(r.detail ? { message: r.detail } : {}),
            },
          });
      rt.emit({
        type: "qa.run_completed",
        taskId: args.taskId,
        payload: {
          runId,
          target: candidate,
          passed: qa.passed,
          failed: qa.failed + report.results.filter((r) => !r.ok && r.kind !== "suite").length,
          durationMs: qa.durationMs,
        },
      });
    });
    if (!report.ok) {
      deleteBranch(repo, candidate);
      q.finish(true); // reopen: the task returns to the back of the queue after a debugging pass
      return { status: "qa_failed", qa };
    }
    fastForward(repo, INTEGRATED, sha, base);
    deleteBranch(repo, candidate);
    q.finish(false); // merged: drop from the queue
    rt.tx(() =>
      rt.emit({
        type: "git.merged",
        agentId: args.agentId,
        taskId: args.taskId,
        payload: { taskId: args.taskId, integratedSha: sha },
      }),
    );
    const files = changedFiles(repo, base, sha);
    // Durable after-commit effects via the outbox (P9-06): incremental Graphify refresh, parallel-agent
    // heads-ups, and the task_merged checkpoint. Handlers are registered by registerMergeEffects.
    const racing = rt.repos.tasks
      .where({ project_id: rt.id })
      .filter((x) => x.stage === "working" && x.id !== args.taskId && x.assigned_agent_id)
      .map((x) => x.assigned_agent_id!);
    rt.tx(() => {
      rt.outbox.enqueue("graph_refresh", `graph-${args.taskId}-${sha}`, { files });
      if (racing.length)
        rt.outbox.enqueue("notify", `moved-${args.taskId}-${sha}`, {
          body: `integrated moved to ${sha.slice(0, 7)} (after ${args.taskId} merged). Rebase before requesting merge if your branch overlaps.`,
          agentIds: [...new Set(racing)],
          taskId: args.taskId,
        });
    });
    await takeCheckpoint(rt, "task_merged", `Task ${args.taskId} merged`).catch(() => undefined);
    for (const l of mergeListeners) Promise.resolve(l(rt, files)).catch(() => undefined);
    return { status: "merged", integratedSha: sha, qa };
  });
}
