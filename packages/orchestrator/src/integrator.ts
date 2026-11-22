// The integrator (TA §17.2): a daemon service, not an LLM. One merge at a time. QA tests the candidate before
// `integrated` moves, so `integrated` is always green.
import { join } from "node:path";
import {
  addWorktree,
  changedFiles,
  createCandidate,
  deleteBranch,
  fastForward,
  INTEGRATED,
  probeMerge,
  removeWorktree,
  revParse,
} from "@agileforge/gitops";
import { runSuite, type TestRun } from "@agileforge/qa";
import { newId } from "@agileforge/shared";
import type { ProjectRuntime } from "./hub.ts";

/** Called after every merge into integrated (e.g. the post-merge memory/graph refresh, TA §12.4). */
export const mergeListeners = new Set<(rt: ProjectRuntime, changedFiles: string[]) => unknown>();

export type MergeOutcome =
  | { status: "merged"; integratedSha: string; qa: TestRun }
  | { status: "conflict"; files: string[] }
  | { status: "qa_failed"; qa: TestRun };

let candidateCounter = 0;
let chain: Promise<unknown> = Promise.resolve();

/** Serialises merges across the daemon (single merge queue). */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

export function requestMerge(
  rt: ProjectRuntime,
  args: { taskId: string; branch: string; agentId: string; testCommand?: string },
): Promise<MergeOutcome> {
  return serial(async () => {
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
    let qa: TestRun;
    try {
      qa = await runSuite(wt, args.testCommand ? { override: args.testCommand } : {});
    } finally {
      removeWorktree(repo, wt);
    }
    rt.tx(() => {
      for (const t of qa.tests.slice(0, 500)) {
        rt.emit({
          type: "qa.test_result",
          taskId: args.taskId,
          payload: { runId, testId: t.id, status: t.status, ...(t.message ? { message: t.message } : {}) },
        });
      }
      rt.emit({
        type: "qa.run_completed",
        taskId: args.taskId,
        payload: { runId, target: candidate, passed: qa.passed, failed: qa.failed, durationMs: qa.durationMs },
      });
    });
    if (!qa.ok) {
      deleteBranch(repo, candidate);
      return { status: "qa_failed", qa };
    }
    fastForward(repo, INTEGRATED, sha, base);
    deleteBranch(repo, candidate);
    rt.tx(() =>
      rt.emit({
        type: "git.merged",
        agentId: args.agentId,
        taskId: args.taskId,
        payload: { taskId: args.taskId, integratedSha: sha },
      }),
    );
    const files = changedFiles(repo, base, sha);
    for (const l of mergeListeners) Promise.resolve(l(rt, files)).catch(() => undefined);
    return { status: "merged", integratedSha: sha, qa };
  });
}
