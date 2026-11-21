// Durable tool-execution ledger (TA §9.4). States: NOT_STARTED → IN_FLIGHT (fsync before executing) →
// COMPLETED | DENIED; after a crash IN_FLIGHT becomes OUTCOME_UNKNOWN. Two logs, as in DeepSeek Harness
// (pattern from vendor/deepseek-harness): `ledger.jsonl` records every attempt; the session records only what the
// model saw. Ordering rules follow Pi Durable: append → fsync → acknowledge.
import { existsSync, readFileSync } from "node:fs";
import { appendDurable } from "./session.ts";

export type LedgerState = "NOT_STARTED" | "IN_FLIGHT" | "COMPLETED" | "OUTCOME_UNKNOWN" | "DENIED";

export interface LedgerRecord {
  callId: string;
  tool: string;
  args: unknown;
  state: LedgerState;
  ts: number;
  taskId?: string;
  resultSummary?: string;
  isError?: boolean;
  diff?: string;
  /** For file tools: sha of the file after the call, used to resolve OUTCOME_UNKNOWN. */
  postHash?: string;
  path?: string;
  reason?: string;
}

/** Mirror into the daemon's `tool_executions` table (the worker can't write the DB directly). */
export type LedgerMirror = (r: LedgerRecord) => void;

export class Ledger {
  private latest = new Map<string, LedgerRecord>();

  constructor(
    readonly file: string,
    private readonly mirror?: LedgerMirror,
  ) {
    if (existsSync(file)) {
      for (const l of readFileSync(file, "utf8").split("\n")) {
        if (!l.trim()) continue;
        try {
          const r = JSON.parse(l) as LedgerRecord;
          this.latest.set(r.callId, r);
        } catch {}
      }
    }
  }

  private put(r: LedgerRecord): LedgerRecord {
    appendDurable(this.file, JSON.stringify(r));
    this.latest.set(r.callId, r);
    this.mirror?.(r);
    return r;
  }

  get(callId: string): LedgerRecord | undefined {
    return this.latest.get(callId);
  }

  inFlight(callId: string, tool: string, args: unknown, taskId?: string): LedgerRecord {
    return this.put({ callId, tool, args, state: "IN_FLIGHT", ts: Date.now(), ...(taskId ? { taskId } : {}) });
  }

  completed(callId: string, patch: Partial<LedgerRecord>): LedgerRecord {
    const prev = this.latest.get(callId);
    return this.put({
      ...(prev ?? { callId, tool: "?", args: {} }),
      ...patch,
      callId,
      state: "COMPLETED",
      ts: Date.now(),
    } as LedgerRecord);
  }

  denied(callId: string, tool: string, args: unknown, reason: string): LedgerRecord {
    return this.put({ callId, tool, args, state: "DENIED", ts: Date.now(), reason });
  }

  /** Crash recovery: every IN_FLIGHT becomes OUTCOME_UNKNOWN. Returns the affected records. */
  reconcile(): LedgerRecord[] {
    const unknown = [...this.latest.values()].filter((r) => r.state === "IN_FLIGHT");
    return unknown.map((r) => this.put({ ...r, state: "OUTCOME_UNKNOWN", ts: Date.now() }));
  }

  all(): LedgerRecord[] {
    return [...this.latest.values()];
  }
}
