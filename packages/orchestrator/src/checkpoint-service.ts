// Checkpoint service: gathers agent cursors, takes checkpoints at lifecycle moments, and forks from one (TA §24).
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import {
  type AgentCursor,
  type CheckpointKind,
  carryRows,
  createCheckpoint,
  discardPreview,
  restoreCheckpoint,
} from "@agileforge/checkpoints";
import type { CheckpointRow } from "@agileforge/store";
import type { ProjectHub, ProjectRuntime } from "./hub.ts";

/** Current leaf of a session JSONL (last `leaf` record, else the last entry). Mirrors harness Session semantics. */
export function sessionLeaf(file: string): string | null {
  if (!existsSync(file)) return null;
  let leaf: string | null = null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as { type: string; id?: string; leafId?: string | null };
      if (e.type === "leaf") leaf = e.leafId ?? null;
      else if (e.type !== "session" && e.id) leaf = e.id;
    } catch {}
  }
  return leaf;
}

/** Appends a leaf record (same format the harness writes), moving the active branch without deleting anything. */
export function writeSessionLeaf(file: string, leafId: string | null): void {
  if (!existsSync(file)) return;
  appendFileSync(file, `${JSON.stringify({ type: "leaf", leafId, ts: Date.now() })}\n`);
}

export function agentCursors(rt: ProjectRuntime): Record<string, AgentCursor> {
  const out: Record<string, AgentCursor> = {};
  for (const a of rt.repos.agents.where({ project_id: rt.id })) {
    out[a.id] = { sessionFile: a.session_file, leafId: sessionLeaf(a.session_file), worktree: a.worktree_path };
  }
  return out;
}

export async function takeCheckpoint(
  rt: ProjectRuntime,
  kind: CheckpointKind | string,
  label: string,
): Promise<CheckpointRow> {
  const row = await createCheckpoint({
    store: rt.store,
    projectId: rt.id,
    repo: rt.project.repo_path,
    snapshotsDir: rt.paths.snapshots,
    kind: kind as CheckpointKind,
    label,
    cursors: agentCursors(rt),
  });
  rt.tx(() => rt.emit({ type: "checkpoint.created", payload: { checkpointId: row.id, kind, label } }));
  return row;
}

export const previewRestart = (rt: ProjectRuntime, checkpointId: string) => discardPreview(rt.store, checkpointId);

/**
 * Restart from a checkpoint = fork (TA §24.3): the caller has paused the project and stopped its workers.
 * Returns the reopened runtime on the new timeline (left paused; the human resumes).
 */
export async function forkFromCheckpoint(
  hub: ProjectHub,
  rt: ProjectRuntime,
  checkpointId: string,
): Promise<ProjectRuntime> {
  const ck = rt.repos.checkpoints.require(checkpointId);
  await rt.outbox.drain();
  const carry = carryRows(rt.store, rt.id);
  const controlPath = rt.paths.control;
  const repo = rt.project.repo_path;
  hub.detach(rt.id);
  const res = restoreCheckpoint({
    controlPath,
    repo,
    checkpoint: ck,
    carry,
    setLeaf: (_a, file, leaf) => writeSessionLeaf(file, leaf),
  });
  const fresh = hub.get(rt.id);
  fresh.tx(() => {
    fresh.emit({ type: "project.forked", payload: { fromCheckpointId: ck.id, newTimelineId: res.newTimelineId } });
    fresh.emit({ type: "checkpoint.restored", payload: { checkpointId: ck.id, timelineId: res.newTimelineId } });
    fresh.emit({ type: "project.paused", payload: { reason: `restarted from "${ck.label}"` } });
  });
  fresh.outbox.start();
  return fresh;
}
