// Cost and token roll-ups (TA §25.4; plan P12-01): per agent, task, sprint, profile, provider and phase, folded from
// the event log alone (llm.usage + phase/stage changes), so they are rebuildable after a restart or on a fork.
import type { AnyEvent } from "@agileforge/events";

export const GROUPS = ["agent", "task", "sprint", "profile", "provider", "model", "phase"] as const;
export type GroupBy = (typeof GROUPS)[number];

export interface UsageRow {
  key: string;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** cached / input (0 when no input). */
  cacheHitRate: number;
}

export interface UsageSample {
  ts: number;
  agentId: string | null;
  taskId: string | null;
  phase: string;
  provider: string;
  model: string;
  profile: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** llm.usage events annotated with the phase they happened in (walking project.phase_changed in order). */
export function usageSamples(events: readonly AnyEvent[]): UsageSample[] {
  let phase = "initializing";
  const out: UsageSample[] = [];
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.type === "project.phase_changed") phase = e.payload.to;
    else if (e.type === "llm.usage")
      out.push({
        ts: e.ts,
        agentId: e.agentId ?? null,
        taskId: e.taskId ?? null,
        phase,
        provider: e.payload.provider,
        model: e.payload.model,
        profile: e.payload.profile ?? "?",
        inputTokens: e.payload.inputTokens,
        cachedInputTokens: e.payload.cachedInputTokens,
        outputTokens: e.payload.outputTokens,
        costUsd: e.payload.costUsd,
      });
  }
  return out;
}

/** Group samples; `sprintOf(taskId)` maps tasks to sprints (sprint grouping only). Sorted by cost, desc. */
export function rollup(
  samples: readonly UsageSample[],
  by: GroupBy,
  sprintOf: (taskId: string) => string | null = () => null,
): UsageRow[] {
  const key = (s: UsageSample): string => {
    switch (by) {
      case "agent":
        return s.agentId ?? "(daemon)";
      case "task":
        return s.taskId ?? "(no task)";
      case "sprint":
        return (s.taskId && sprintOf(s.taskId)) || "(no sprint)";
      case "profile":
        return s.profile;
      case "provider":
        return s.provider;
      case "model":
        return `${s.provider}/${s.model}`;
      case "phase":
        return s.phase;
    }
  };
  const rows = new Map<string, UsageRow>();
  for (const s of samples) {
    const k = key(s);
    const r = rows.get(k) ?? {
      key: k,
      calls: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      cacheHitRate: 0,
    };
    r.calls++;
    r.inputTokens += s.inputTokens;
    r.cachedInputTokens += s.cachedInputTokens;
    r.outputTokens += s.outputTokens;
    r.costUsd += s.costUsd;
    rows.set(k, r);
  }
  for (const r of rows.values()) r.cacheHitRate = r.inputTokens ? r.cachedInputTokens / r.inputTokens : 0;
  return [...rows.values()].sort((a, b) => b.costUsd - a.costUsd || a.key.localeCompare(b.key));
}

export function totals(samples: readonly UsageSample[]): UsageRow {
  return rollup(samples, "provider").reduce(
    (t, r) => ({
      key: "total",
      calls: t.calls + r.calls,
      inputTokens: t.inputTokens + r.inputTokens,
      cachedInputTokens: t.cachedInputTokens + r.cachedInputTokens,
      outputTokens: t.outputTokens + r.outputTokens,
      costUsd: t.costUsd + r.costUsd,
      cacheHitRate: 0,
    }),
    {
      key: "total",
      calls: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      cacheHitRate: 0,
    } as UsageRow,
  );
}

/** Spend per time bucket (sparkline); `buckets` evenly spaced over [from, to]. */
export function spendSeries(samples: readonly UsageSample[], buckets = 24, from?: number, to?: number): number[] {
  if (!samples.length) return Array(buckets).fill(0);
  const lo = from ?? Math.min(...samples.map((s) => s.ts));
  const hi = Math.max(lo + 1, to ?? Math.max(...samples.map((s) => s.ts)));
  const out = Array(buckets).fill(0) as number[];
  for (const s of samples) {
    const i = Math.min(buckets - 1, Math.max(0, Math.floor(((s.ts - lo) / (hi - lo)) * buckets)));
    out[i]! += s.costUsd;
  }
  return out;
}

/** Provider fallbacks seen (llm.fallback), most frequent first. */
export function fallbacks(
  events: readonly AnyEvent[],
): Array<{ from: string; to: string; count: number; lastReason: string }> {
  const m = new Map<string, { from: string; to: string; count: number; lastReason: string }>();
  for (const e of events) {
    if (e.type !== "llm.fallback") continue;
    const k = `${e.payload.from}→${e.payload.to}`;
    const r = m.get(k) ?? { from: e.payload.from, to: e.payload.to, count: 0, lastReason: "" };
    r.count++;
    r.lastReason = e.payload.reason;
    m.set(k, r);
  }
  return [...m.values()].sort((a, b) => b.count - a.count);
}

/** CSV export (one row per group), stable column order. */
export function toCsv(rows: readonly UsageRow[], by: GroupBy): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [`${by},calls,input_tokens,cached_input_tokens,output_tokens,cost_usd,cache_hit_rate`];
  for (const r of rows)
    lines.push(
      [
        esc(r.key),
        r.calls,
        r.inputTokens,
        r.cachedInputTokens,
        r.outputTokens,
        r.costUsd.toFixed(6),
        r.cacheHitRate.toFixed(4),
      ].join(","),
    );
  return `${lines.join("\n")}\n`;
}
