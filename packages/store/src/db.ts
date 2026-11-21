import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type SqlValue = string | number | bigint | boolean | null | Uint8Array;
export type Params = Record<string, SqlValue> | SqlValue[];

/**
 * Thin wrapper over bun:sqlite for control.sqlite.
 * One writer (the daemon), WAL, synchronous=FULL, FKs on (TA §23).
 * `tx()` nests via savepoints; `afterCommit()` callbacks run only if the outermost transaction commits
 * (the outbox rule: side effects never fire for state that rolled back).
 */
export class Store {
  readonly db: Database;
  private depth = 0;
  private pending: Array<() => void> = [];

  constructor(
    readonly path: string,
    opts: { readonly?: boolean } = {},
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, opts.readonly ? { readonly: true } : { create: true, strict: true });
    if (!opts.readonly) {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = FULL;");
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
  }

  get inTransaction(): boolean {
    return this.depth > 0;
  }

  tx<T>(fn: () => T): T {
    const outer = this.depth === 0;
    const sp = `sp${this.depth}`;
    this.db.exec(outer ? "BEGIN IMMEDIATE" : `SAVEPOINT ${sp}`);
    this.depth++;
    try {
      const out = fn();
      if (out instanceof Promise) throw new Error("Store.tx callbacks must be synchronous");
      this.depth--;
      this.db.exec(outer ? "COMMIT" : `RELEASE ${sp}`);
      if (outer) this.flush();
      return out;
    } catch (e) {
      this.depth--;
      this.db.exec(outer ? "ROLLBACK" : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      if (outer) this.pending = [];
      throw e;
    }
  }

  /** Runs `fn` after the current outermost transaction commits (immediately if none is open). */
  afterCommit(fn: () => void): void {
    if (this.depth === 0) fn();
    else this.pending.push(fn);
  }

  private flush(): void {
    const fns = this.pending;
    this.pending = [];
    for (const fn of fns) {
      try {
        fn();
      } catch (e) {
        console.error("afterCommit callback failed", e);
      }
    }
  }

  run(sql: string, params: Params = {}): { changes: number; lastInsertRowid: number } {
    const r = this.db.query(sql).run(params as never);
    return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
  }

  get<T>(sql: string, params: Params = {}): T | undefined {
    return (this.db.query(sql).get(params as never) as T | null) ?? undefined;
  }

  all<T>(sql: string, params: Params = {}): T[] {
    return this.db.query(sql).all(params as never) as T[];
  }

  /** Consistent copy of the live DB (used by checkpoints, TA §24.1). */
  snapshotTo(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    this.db.query("VACUUM INTO ?").run(path);
  }

  close(): void {
    this.db.close();
  }
}
