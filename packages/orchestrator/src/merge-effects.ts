// Post-merge durable effects (plan P9-06; TA §17.2, dsh-superagent after-commit outbox pattern adapted in P1):
// `git_merge` performs a queued merge and stages the task, `graph_refresh` runs the incremental Graphify +
// memory index refresh, `notify` sends the parallel-agent heads-ups (§16.3). Enqueues happen inside the
// integrator's state-change transaction, handlers run after commit; dedupe keys make replays idempotent.

import { Later } from "@agileforge/events";
import type { Embedder } from "@agileforge/memory";
import { takeCheckpoint } from "./checkpoint-service.ts";
import { isPaused } from "./control.ts";
import type { ProjectRuntime } from "./hub.ts";
import { refreshMemoryAfterMerge } from "./ingesting.ts";
import { requestMerge } from "./integrator.ts";
import { setStage } from "./single-task.ts";

export interface MergeEffectsDeps {
  embedder?: Embedder;
}

/** Call once per project before `rt.outbox.start()` (daemon main + resume loop). */
export function registerMergeEffects(rt: ProjectRuntime, deps: MergeEffectsDeps = {}): void {
  rt.outbox.handle(
    "git_merge",
    async (payload) => {
      const p = payload as { taskId: string; branch: string; agentId: string; testCommand?: string };
      const r = await requestMerge(rt, { ...p });
      if (r.status === "merged") {
        rt.tx(() => rt.repos.tasks.update(p.taskId, { merge_sha: r.integratedSha, updated_at: Date.now() }));
        setStage(rt, p.taskId, "done");
      } else {
        // Reopen for a debugging pass: blocked with the reason; the queue already pushed it back.
        const reason =
          r.status === "conflict"
            ? `merge conflict in ${(r.files ?? []).join(", ") || "branch"}`
            : "qa failed on the candidate";
        setStage(rt, p.taskId, "blocked", reason);
      }
    },
    { ordered: true, limit: () => (isPaused(rt) ? 0 : 1) },
  );

  rt.outbox.handle(
    "graph_refresh",
    async (payload) => {
      if (isPaused(rt)) throw new Later("project paused");
      const p = payload as { files: string[] };
      await refreshMemoryAfterMerge(rt, p.files ?? [], deps.embedder);
    },
    { ordered: true, limit: () => (isPaused(rt) ? 0 : 1) },
  );

  rt.outbox.handle("notify", async (payload) => {
    const p = payload as { body: string; agentIds: string[]; taskId?: string };
    rt.tx(() => {
      for (const agentId of p.agentIds ?? [])
        rt.emit({
          type: "agent.message",
          ...(p.taskId ? { taskId: p.taskId } : {}),
          agentId,
          payload: {
            from: "integrator",
            to: agentId,
            body: p.body,
            kind: "integrated_moved",
            contextId: p.taskId ? `task-${p.taskId}` : "sprint",
          },
        });
    });
  });
}

/** Queue a merge for the scheduler path (P9-12); single-task keeps the direct await for its feedback loop. */
export function queueMerge(
  rt: ProjectRuntime,
  t: { taskId: string; branch: string; agentId: string; testCommand?: string },
): void {
  rt.tx(() => {
    rt.outbox.enqueue("git_merge", `git-merge-${t.taskId}`, t);
    setStage(rt, t.taskId, "merging");
  });
}

/** The merged-task checkpoint (TA §16.7 checkpoint list) — taken by the integrator after a fast-forward. */
export const checkpointTaskMerged = (rt: ProjectRuntime, taskId: string) =>
  takeCheckpoint(rt, "task_merged", `Task ${taskId} merged`);
