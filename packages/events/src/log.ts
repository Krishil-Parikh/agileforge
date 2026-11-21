import { redactValue } from "@agileforge/shared";
import type { EventRow, Store } from "@agileforge/store";
import type { AgileEvent, AnyEvent, EventInput, EventType } from "./types.ts";

export type Listener = (ev: AnyEvent) => void;

function toEvent(row: EventRow): AnyEvent {
  return {
    seq: row.seq,
    projectId: row.project_id,
    timelineId: row.timeline_id,
    ts: row.ts,
    type: row.type as EventType,
    agentId: row.agent_id,
    taskId: row.task_id,
    payload: JSON.parse(row.payload_json),
  } as AnyEvent;
}

/**
 * Append-only event log over the `events` table.
 * `append` joins the caller's transaction; listeners are notified only after it commits,
 * so subscribers never see an event whose state change rolled back.
 */
export class EventLog {
  private listeners = new Set<Listener>();
  constructor(
    readonly store: Store,
    private readonly opts: { now?: () => number; secrets?: () => readonly string[] } = {},
  ) {}

  append<T extends EventType>(projectId: string, timelineId: string, input: EventInput<T>): AgileEvent<T> {
    const ts = this.opts.now?.() ?? Date.now();
    const payload = redactValue(input.payload, this.opts.secrets?.() ?? []);
    const { lastInsertRowid } = this.store.run(
      `INSERT INTO events (project_id, timeline_id, ts, type, agent_id, task_id, payload_json)
       VALUES ($p, $tl, $ts, $type, $a, $t, $pl)`,
      {
        p: projectId,
        tl: timelineId,
        ts,
        type: input.type,
        a: input.agentId ?? null,
        t: input.taskId ?? null,
        pl: JSON.stringify(payload),
      },
    );
    const ev = {
      seq: lastInsertRowid,
      projectId,
      timelineId,
      ts,
      type: input.type,
      agentId: input.agentId ?? null,
      taskId: input.taskId ?? null,
      payload,
    } as AgileEvent<T>;
    this.store.afterCommit(() => this.emit(ev as unknown as AnyEvent));
    return ev;
  }

  /** Events with seq > `after`, oldest first. */
  after(projectId: string, after: number, limit = 5000, timelineId?: string): AnyEvent[] {
    const rows = this.store.all<EventRow>(
      `SELECT * FROM events WHERE project_id = $p AND seq > $s ${timelineId ? "AND timeline_id = $tl" : ""}
       ORDER BY seq LIMIT $l`,
      timelineId
        ? { p: projectId, s: after, l: limit, tl: timelineId }
        : { p: projectId, s: after, l: limit },
    );
    return rows.map(toEvent);
  }

  lastSeq(projectId?: string): number {
    const r = projectId
      ? this.store.get<{ s: number | null }>("SELECT MAX(seq) AS s FROM events WHERE project_id = $p", {
          p: projectId,
        })
      : this.store.get<{ s: number | null }>("SELECT MAX(seq) AS s FROM events");
    return r?.s ?? 0;
  }

  count(projectId: string, after = 0): number {
    return (
      this.store.get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE project_id = $p AND seq > $s", {
        p: projectId,
        s: after,
      })?.n ?? 0
    );
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(ev: AnyEvent): void {
    for (const l of this.listeners) {
      try {
        l(ev);
      } catch (e) {
        console.error("event listener failed", e);
      }
    }
  }
}
