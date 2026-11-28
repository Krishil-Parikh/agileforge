// Full-fidelity call traces: every LLM call (the exact system prompt, messages, tools and parameters sent, and the
// complete answer), every tool call (full arguments and full result) and every memory/dataset call (query and what
// came back). One JSON object per line under <project>/logs/trace/<YYYY-MM-DD>-<process>.jsonl — each process
// (the daemon, every agent worker) writes its own file, so concurrent appends never interleave. Credentials are
// redacted before anything touches disk. AF_TRACE=0 turns tracing off.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { redactValue } from "./redact.ts";

export type TraceKind = "llm" | "tool" | "memory" | "http";

export interface TraceRecord {
  /** Unique per record (process-local counter + time). */
  id: string;
  ts: number;
  kind: TraceKind;
  /** Tool name, LLM purpose/profile, or route. */
  name: string;
  projectId?: string;
  agentId?: string;
  taskId?: string;
  durationMs?: number;
  ok?: boolean;
  /** Exactly what went in (redacted). */
  input?: unknown;
  /** Exactly what came back (redacted). */
  output?: unknown;
  error?: string;
  /** Model actually used, token usage, cost, fallbacks… */
  meta?: Record<string, unknown>;
}

export const traceEnabled = () => process.env.AF_TRACE !== "0";
const day = (ts: number) => new Date(ts).toISOString().slice(0, 10);
let counter = 0;
export const traceId = () => `${Date.now().toString(36)}-${(++counter).toString(36)}`;

/** Appends records for one process into one project's trace directory. Never throws: tracing must not break work. */
export class TraceWriter {
  constructor(
    readonly dir: string,
    readonly process: string,
    private readonly secrets: () => readonly string[] = () => [],
  ) {}

  write(rec: Omit<TraceRecord, "id" | "ts"> & { id?: string; ts?: number }): void {
    if (!traceEnabled()) return;
    try {
      const full: TraceRecord = { id: rec.id ?? traceId(), ts: rec.ts ?? Date.now(), ...rec } as TraceRecord;
      mkdirSync(this.dir, { recursive: true });
      appendFileSync(
        join(this.dir, `${day(full.ts)}-${this.process.replace(/[^\w.-]/g, "_")}.jsonl`),
        `${JSON.stringify(redactValue(full, this.secrets()))}\n`,
      );
    } catch {
      /* a full disk or a locked file must not stop the team */
    }
  }
}

export interface TraceQuery {
  kind?: TraceKind | TraceKind[];
  agentId?: string;
  taskId?: string;
  /** Case-insensitive substring over name + serialized input/output. */
  text?: string;
  since?: number;
  limit?: number;
}

/** All records under `dir` (every process, every day) matching `q`, oldest first; `limit` keeps the newest N. */
export function readTraces(dir: string, q: TraceQuery = {}): TraceRecord[] {
  if (!existsSync(dir)) return [];
  const kinds = q.kind ? new Set(Array.isArray(q.kind) ? q.kind : [q.kind]) : null;
  const needle = q.text?.toLowerCase();
  const out: TraceRecord[] = [];
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .sort();
  for (const f of files) {
    if (q.since && f.slice(0, 10) < day(q.since)) continue;
    for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
      if (!line) continue;
      let r: TraceRecord;
      try {
        r = JSON.parse(line) as TraceRecord;
      } catch {
        continue;
      }
      if (kinds && !kinds.has(r.kind)) continue;
      if (q.agentId && r.agentId !== q.agentId) continue;
      if (q.taskId && r.taskId !== q.taskId) continue;
      if (q.since && r.ts < q.since) continue;
      if (
        needle &&
        !`${r.name}\n${JSON.stringify(r.input)}\n${JSON.stringify(r.output)}`.toLowerCase().includes(needle)
      )
        continue;
      out.push(r);
    }
  }
  out.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
  return q.limit ? out.slice(-q.limit) : out;
}

/** Memory-ish tool names are traced as kind "memory" (search, notes, graph, datasets). */
export const isMemoryTool = (name: string) =>
  /^(memory|vault|note|recall|remember|graph|dataset|project_memory|private_memory)/i.test(name) ||
  /_(memory|note|graph)s?$/i.test(name);
