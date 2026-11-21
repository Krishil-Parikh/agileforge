// Adapted from deepseek-ai/dsh-superagent-prototype@8c32a9dc5d:src/app/effects.ts + outbox.ts —
// mapped onto the TA §23 `outbox` table (status column, dedupe_key, next_at, dead-lettering),
// health board removed, crash recovery added (in_flight → queued on start), typed kinds per TA.
import { newId } from "@agileforge/shared";
import type { OutboxRow, Store } from "@agileforge/store";

/** Thrown by a handler when the effect cannot run yet (paused, slot busy); retried without counting a failure. */
export class Later extends Error {}

export type OutboxKind = "a2a_send" | "git_merge" | "graph_refresh" | "notify" | (string & {});

interface Handler {
  run: (payload: unknown, row: OutboxRow) => Promise<void>;
  /** How many may run at once now; 0 holds the kind (e.g. while the project is paused). */
  limit: () => number;
  /** Initial and maximum retry backoff, ms. */
  retry: readonly [number, number];
  /** Rows of this kind run one at a time in insertion order; a failing row holds back later ones. */
  ordered: boolean;
  /** After this many failures the row is dead-lettered. */
  maxAttempts: number;
}

export type HandlerOptions = Partial<Omit<Handler, "run">>;

/**
 * Durable side-effect queue. `enqueue` writes in the caller's transaction (TA §23 "outbox rule");
 * dispatch starts only after commit. `dedupe_key` makes enqueue idempotent, so a replayed state change
 * never performs its side effect twice.
 */
export class Outbox {
  private handlers = new Map<string, Handler>();
  private running = new Map<string, Promise<void>>();
  private started = false;
  private stopped = false;
  private scheduled = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: Store,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Returns false if a row with the same dedupe key already exists (in any status). */
  enqueue(kind: OutboxKind, dedupeKey: string, payload: unknown, opts: { delayMs?: number } = {}): boolean {
    const r = this.store.run(
      `INSERT OR IGNORE INTO outbox (id, kind, dedupe_key, payload_json, status, attempts, next_at)
       VALUES ($id, $k, $d, $p, 'queued', 0, $n)`,
      {
        id: newId("obx"),
        k: kind,
        d: dedupeKey,
        p: JSON.stringify(payload ?? null),
        n: this.now() + (opts.delayMs ?? 0),
      },
    );
    this.store.afterCommit(() => this.kick());
    return r.changes > 0;
  }

  handle(kind: OutboxKind, run: Handler["run"], opts: HandlerOptions = {}): void {
    if (this.handlers.has(kind)) throw new Error(`outbox kind ${kind} already has a handler`);
    const ordered = opts.ordered ?? false;
    const limit = opts.limit ?? (() => 1);
    this.handlers.set(kind, {
      run,
      ordered,
      limit: ordered ? () => Math.min(1, limit()) : limit,
      retry: opts.retry ?? [1000, 60_000],
      maxAttempts: opts.maxAttempts ?? 8,
    });
    this.kick();
  }

  /** Crash recovery: anything left in_flight by a dead process is re-queued, then dispatch begins. */
  start(): void {
    this.store.run("UPDATE outbox SET status = 'queued' WHERE status = 'in_flight'");
    this.started = true;
    this.stopped = false;
    this.kick();
  }

  /** Stop starting new effects (pause / shutdown) and wait for running ones. Queued rows stay for next start. */
  async drain(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await Promise.allSettled([...this.running.values()]);
  }

  resume(): void {
    this.stopped = false;
    this.kick();
  }

  /** Resolves when nothing of `kind` (or anything) is running or due. Useful in tests. */
  async idle(kind?: OutboxKind): Promise<void> {
    for (;;) {
      this.dispatch();
      const tasks = [...this.running.entries()].filter(([,]) => true);
      const relevant = kind
        ? tasks.filter(
            ([id]) =>
              this.store.get<{ kind: string }>("SELECT kind FROM outbox WHERE id=$i", { i: id })?.kind ===
              kind,
          )
        : tasks;
      if (!relevant.length) return;
      await Promise.allSettled(relevant.map(([, p]) => p));
    }
  }

  rows(status?: OutboxRow["status"]): OutboxRow[] {
    return status
      ? this.store.all<OutboxRow>("SELECT * FROM outbox WHERE status = $s ORDER BY rowid", { s: status })
      : this.store.all<OutboxRow>("SELECT * FROM outbox ORDER BY rowid");
  }

  kick(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.dispatch();
    });
  }

  private dispatch(): void {
    if (!this.started || this.stopped) return;
    const now = this.now();
    let nextDue = Number.POSITIVE_INFINITY;
    for (const [kind, h] of this.handlers) {
      const active = this.store
        .all<OutboxRow>("SELECT * FROM outbox WHERE kind = $k AND status = 'in_flight'", { k: kind })
        .filter((r) => this.running.has(r.id)).length;
      const rows = h.ordered
        ? this.store.all<OutboxRow>(
            "SELECT * FROM outbox WHERE kind = $k AND status IN ('queued','in_flight') ORDER BY rowid LIMIT 1",
            { k: kind },
          )
        : this.store.all<OutboxRow>(
            "SELECT * FROM outbox WHERE kind = $k AND status = 'queued' ORDER BY rowid LIMIT 64",
            { k: kind },
          );
      let room = h.limit() - active;
      for (const row of rows) {
        if (row.status !== "queued") break;
        if (row.next_at > now) {
          nextDue = Math.min(nextDue, row.next_at);
          if (h.ordered) break;
          continue;
        }
        if (room-- <= 0) break;
        this.launch(h, row);
      }
    }
    if (Number.isFinite(nextDue)) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => this.kick(), Math.max(5, nextDue - now));
    }
  }

  private launch(h: Handler, row: OutboxRow): void {
    this.store.run("UPDATE outbox SET status = 'in_flight' WHERE id = $i", { i: row.id });
    const p = this.attempt(h, row).finally(() => {
      this.running.delete(row.id);
      this.kick();
    });
    this.running.set(row.id, p);
  }

  private async attempt(h: Handler, row: OutboxRow): Promise<void> {
    let failure: unknown;
    try {
      await h.run(JSON.parse(row.payload_json), row);
    } catch (e) {
      failure = e ?? new Error("unknown failure");
    }
    if (failure === undefined) {
      this.store.run("UPDATE outbox SET status = 'done', last_error = NULL WHERE id = $i", { i: row.id });
    } else if (failure instanceof Later) {
      this.store.run("UPDATE outbox SET status = 'queued', next_at = $n WHERE id = $i", {
        i: row.id,
        n: this.now() + h.retry[0],
      });
    } else {
      const attempts = row.attempts + 1;
      const delay = Math.min(h.retry[1], h.retry[0] * 2 ** Math.min(row.attempts, 16));
      this.store.run(
        "UPDATE outbox SET status = $s, attempts = $a, last_error = $e, next_at = $n WHERE id = $i",
        {
          i: row.id,
          s: attempts >= h.maxAttempts ? "dead" : "queued",
          a: attempts,
          e: String(failure instanceof Error ? failure.message : failure).slice(0, 1000),
          n: this.now() + delay,
        },
      );
    }
  }
}
