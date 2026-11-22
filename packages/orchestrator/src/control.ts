// Pause / resume (TA §24.2): paused=1 in one transaction, stop new outbox dispatch, ask workers to stop at the next
// turn boundary, take a "Paused" checkpoint. Resume reverses it. Nothing new starts while paused.
import { takeCheckpoint } from "./checkpoint-service.ts";
import type { ProjectRuntime } from "./hub.ts";
import { clearRecovery } from "./recovery.ts";

/** What the daemon's worker supervisor exposes for project-wide control. */
export interface WorkerControl {
  pauseAgents(projectId: string): Promise<void>;
  resumeAgents(projectId: string): Promise<void>;
  stopAgents(projectId: string): Promise<void>;
}

export async function pauseProject(rt: ProjectRuntime, workers: WorkerControl, reason = "paused by SME") {
  if (rt.project.paused) return;
  rt.tx(() => {
    rt.repos.projects.update(rt.id, { paused: 1, updated_at: Date.now() });
    rt.emit({ type: "project.paused", payload: { reason } });
  });
  await rt.outbox.drain();
  await workers.pauseAgents(rt.id);
  await takeCheckpoint(rt, "manual", "Paused").catch(() => undefined);
}

export async function resumeProject(rt: ProjectRuntime, workers: WorkerControl) {
  rt.tx(() => {
    rt.repos.projects.update(rt.id, { paused: 0, updated_at: Date.now() });
    rt.emit({ type: "project.resumed", payload: {} });
  });
  clearRecovery(rt);
  rt.outbox.resume();
  await workers.resumeAgents(rt.id);
}

export const isPaused = (rt: ProjectRuntime) => !!rt.project.paused;
