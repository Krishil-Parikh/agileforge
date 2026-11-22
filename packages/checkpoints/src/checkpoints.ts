// Checkpoint create / restore-as-fork (TA §24). A checkpoint = integrated SHA + each live worktree as a shadow
// commit + the .team-memory subtree + a VACUUM INTO copy of control.sqlite + every agent's session cursor + the
// event seq. Restoring never destroys anything: it creates a new timeline and the old one stays browsable.
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { git, INTEGRATED, revParse, tryRevParse } from "@agileforge/gitops";
import { newId } from "@agileforge/shared";
import { type CheckpointRow, type EventRow, openControlStore, Repos, type Store } from "@agileforge/store";
import { CKPT_MEM_REF, CKPT_REF, CKPT_WT_REF, restoreDir, restoreMemory, snapshotDir } from "./snapshot.ts";

export type CheckpointKind =
  | "project_start"
  | "post_ingestion"
  | "post_kickoff_debate"
  | "sme_docs_approved"
  | "sprint_start"
  | "standup_complete"
  | "task_merged"
  | "sprint_review"
  | "sprint_retro_complete"
  | "pre_verification"
  | "completed"
  | "manual";

export interface AgentCursor {
  sessionFile: string;
  leafId: string | null;
  worktree: string | null;
}

export interface CreateInput {
  store: Store;
  projectId: string;
  repo: string;
  snapshotsDir: string;
  kind: CheckpointKind;
  label: string;
  /** Current agent cursors (session file + leaf) keyed by agent id. */
  cursors: Record<string, AgentCursor>;
}

let lock: Promise<unknown> = Promise.resolve();
/** One checkpoint at a time per process (TA §24.1: "holding a repo lock"). */
function withLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const next = lock.then(fn, fn);
  lock = next.catch(() => undefined);
  return next;
}

export function createCheckpoint(i: CreateInput): Promise<CheckpointRow> {
  return withLock(() => {
    const repos = new Repos(i.store);
    const project = repos.projects.require(i.projectId);
    const id = newId("ckpt");
    const integrated = tryRevParse(i.repo, INTEGRATED) ?? revParse(i.repo, "HEAD");
    // Code: one shadow commit per live worktree.
    for (const [agentId, c] of Object.entries(i.cursors)) {
      if (!c.worktree || !existsSync(c.worktree)) continue;
      const snap = snapshotDir(c.worktree, `ckpt:${id} ${agentId} ${i.label}`);
      git(i.repo, ["update-ref", CKPT_WT_REF(id, agentId), snap.commit]);
    }
    // Project memory: the .team-memory subtree of the repo working tree.
    const mem = snapshotDir(i.repo, `ckpt:${id} memory ${i.label}`, { pathspec: ".team-memory", parent: null });
    git(i.repo, ["update-ref", CKPT_MEM_REF(id), mem.commit]);
    git(i.repo, ["update-ref", CKPT_REF(id), integrated]);
    const parent = i.store.get<{ id: string }>(
      "SELECT id FROM checkpoints WHERE project_id=$p AND timeline_id=$t ORDER BY created_at DESC, id DESC LIMIT 1",
      { p: i.projectId, t: project.timeline_id },
    );
    const eventSeq =
      i.store.get<{ s: number | null }>("SELECT MAX(seq) AS s FROM events WHERE project_id=$p", { p: i.projectId })
        ?.s ?? 0;
    const row: CheckpointRow = {
      id,
      project_id: i.projectId,
      timeline_id: project.timeline_id,
      parent_id: parent?.id ?? null,
      kind: i.kind,
      label: i.label,
      event_seq: eventSeq,
      integrated_sha: integrated,
      shadow_ref: CKPT_REF(id),
      memory_tree_oid: mem.commit,
      db_snapshot_path: join(i.snapshotsDir, `${id}.sqlite`),
      agent_cursors_json: JSON.stringify(i.cursors),
      created_at: Date.now(),
    };
    // Insert first, then snapshot: the snapshot then contains its own checkpoint row.
    i.store.tx(() => {
      repos.checkpoints.insert(row);
      repos.projects.update(i.projectId, { active_checkpoint_id: id });
    });
    i.store.snapshotTo(row.db_snapshot_path);
    return row;
  });
}

/** What restarting from `ckptId` would discard on the current timeline (design §6.17 discard preview). */
export function discardPreview(store: Store, ckptId: string) {
  const repos = new Repos(store);
  const c = repos.checkpoints.require(ckptId);
  const since = (sql: string) =>
    store.all<Record<string, unknown>>(sql, { p: c.project_id, ts: c.created_at, tl: c.timeline_id, seq: c.event_seq });
  return {
    checkpoint: c,
    laterCheckpoints: since(
      "SELECT id, label, kind FROM checkpoints WHERE project_id=$p AND timeline_id=$tl AND created_at > $ts",
    ).length,
    merges: since("SELECT seq FROM events WHERE project_id=$p AND timeline_id=$tl AND seq > $seq AND type='git.merged'")
      .length,
    tasksTouched: since("SELECT id FROM tasks WHERE project_id=$p AND updated_at > $ts").length,
    documents: since(
      "SELECT seq FROM events WHERE project_id=$p AND timeline_id=$tl AND seq > $seq AND type='doc.generated'",
    ).length,
    events: since("SELECT seq FROM events WHERE project_id=$p AND timeline_id=$tl AND seq > $seq").length,
  };
}

export interface RestoreInput {
  /** Path of the live control.sqlite (must be closed by the caller before restore). */
  controlPath: string;
  repo: string;
  checkpoint: CheckpointRow;
  /** Rows to carry from the old DB so the old timeline stays browsable. */
  carry: { checkpoints: CheckpointRow[]; events: EventRow[] };
  /** Sets an agent's session leaf (the session lives in the worker's files). */
  setLeaf: (agentId: string, sessionFile: string, leafId: string | null) => void;
}

export interface RestoreResult {
  newTimelineId: string;
  oldTimelineId: string;
  worktreesRestored: string[];
}

/** Reads everything needed to restore from a still-open DB (call before closing it). */
export function carryRows(store: Store, projectId: string): RestoreInput["carry"] {
  return {
    checkpoints: store.all<CheckpointRow>("SELECT * FROM checkpoints WHERE project_id=$p", { p: projectId }),
    events: store.all<EventRow>("SELECT * FROM events WHERE project_id=$p ORDER BY seq", { p: projectId }),
  };
}

/** Restore = fork (TA §24.3). The caller pauses the project, stops workers and closes the DB first. */
export function restoreCheckpoint(i: RestoreInput): RestoreResult {
  const c = i.checkpoint;
  if (!existsSync(c.db_snapshot_path)) throw new Error(`missing DB snapshot ${c.db_snapshot_path}`);
  // 1. Preserve the old timeline's integrated head, then move integrated back.
  const oldIntegrated = tryRevParse(i.repo, INTEGRATED);
  if (oldIntegrated)
    git(i.repo, ["update-ref", `refs/agileforge/timelines/${c.timeline_id}/integrated-at-fork-${c.id}`, oldIntegrated]);
  git(i.repo, ["update-ref", `refs/heads/${INTEGRATED}`, c.integrated_sha]);
  // 2. Worktrees and memory.
  const cursors = JSON.parse(c.agent_cursors_json) as Record<string, AgentCursor>;
  const restored: string[] = [];
  for (const [agentId, cur] of Object.entries(cursors)) {
    const ref = tryRevParse(i.repo, CKPT_WT_REF(c.id, agentId));
    if (cur.worktree && ref && existsSync(cur.worktree)) {
      restoreDir(cur.worktree, ref);
      restored.push(cur.worktree);
    }
    i.setLeaf(agentId, cur.sessionFile, cur.leafId);
  }
  restoreMemory(i.repo, c.memory_tree_oid);
  // 3. DB: swap in the snapshot, then re-add everything the old timeline had so it stays browsable.
  for (const ext of ["", "-wal", "-shm"]) rmSync(`${i.controlPath}${ext}`, { force: true });
  copyFileSync(c.db_snapshot_path, i.controlPath);
  const store = openControlStore(i.controlPath);
  const newTimelineId = newId("tl");
  try {
    store.tx(() => {
      for (const ck of i.carry.checkpoints) {
        store.run(
          `INSERT OR IGNORE INTO checkpoints (id, project_id, timeline_id, parent_id, kind, label, event_seq, integrated_sha,
             shadow_ref, memory_tree_oid, db_snapshot_path, agent_cursors_json, created_at)
           VALUES ($id,$p,$tl,$par,$k,$l,$s,$i,$r,$m,$d,$c,$t)`,
          {
            id: ck.id,
            p: ck.project_id,
            tl: ck.timeline_id,
            par: ck.parent_id,
            k: ck.kind,
            l: ck.label,
            s: ck.event_seq,
            i: ck.integrated_sha,
            r: ck.shadow_ref,
            m: ck.memory_tree_oid,
            d: ck.db_snapshot_path,
            c: ck.agent_cursors_json,
            t: ck.created_at,
          },
        );
      }
      for (const e of i.carry.events) {
        store.run(
          `INSERT OR IGNORE INTO events (seq, project_id, timeline_id, ts, type, agent_id, task_id, payload_json)
           VALUES ($s,$p,$tl,$ts,$ty,$a,$t,$pl)`,
          {
            s: e.seq,
            p: e.project_id,
            tl: e.timeline_id,
            ts: e.ts,
            ty: e.type,
            a: e.agent_id,
            t: e.task_id,
            pl: e.payload_json,
          },
        );
      }
      store.run("UPDATE projects SET timeline_id=$tl, active_checkpoint_id=$c, paused=1, updated_at=$n WHERE id=$p", {
        tl: newTimelineId,
        c: c.id,
        n: Date.now(),
        p: c.project_id,
      });
      // Tool calls that were in flight at checkpoint time belong to the dead branch now.
      store.run("UPDATE tool_executions SET state='OUTCOME_UNKNOWN' WHERE state='IN_FLIGHT'");
    });
  } finally {
    store.close();
  }
  return { newTimelineId, oldTimelineId: c.timeline_id, worktreesRestored: restored };
}
