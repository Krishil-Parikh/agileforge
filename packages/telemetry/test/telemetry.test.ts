// P12-01: roll-ups by every grouping, spend series, fallbacks, CSV; trace tree with timings; OTLP export.
import { expect, test } from "bun:test";
import type { AnyEvent } from "@agileforge/events";
import {
  exportOtlp,
  fallbacks,
  renderTrace,
  rollup,
  spendSeries,
  taskTrace,
  toCsv,
  toOtlp,
  totals,
  traceTree,
  usageSamples,
} from "../src/index.ts";

let seq = 0;
const ev = (type: string, payload: object, o: { agentId?: string; taskId?: string; ts: number }) =>
  ({
    type,
    payload,
    seq: ++seq,
    ts: o.ts,
    projectId: "p1",
    timelineId: "t",
    agentId: o.agentId ?? null,
    taskId: o.taskId ?? null,
  }) as unknown as AnyEvent;
const usage = (
  agentId: string,
  taskId: string,
  ts: number,
  cost: number,
  o: Partial<{ provider: string; profile: string; cached: number }> = {},
) =>
  ev(
    "llm.usage",
    {
      provider: o.provider ?? "ollama",
      model: "qwen",
      profile: o.profile ?? "dev",
      purpose: "agent_turn",
      inputTokens: 1000,
      cachedInputTokens: o.cached ?? 0,
      outputTokens: 100,
      costUsd: cost,
    },
    { agentId, taskId, ts },
  );

const events: AnyEvent[] = [
  ev("project.phase_changed", { from: "initializing", to: "kickoff" }, { ts: 1000 }),
  usage("arch-01", "", 1100, 0.5, { provider: "google", profile: "architect" }),
  ev("project.phase_changed", { from: "kickoff", to: "sprint_active" }, { ts: 2000 }),
  usage("dev-01", "T-1", 2100, 0.1, { cached: 600 }),
  ev(
    "tool.started",
    { callId: "c1", tool: "run_tests", argsSummary: "bun test" },
    { agentId: "dev-01", taskId: "T-1", ts: 2200 },
  ),
  ev(
    "tool.completed",
    { callId: "c1", tool: "run_tests", ok: false, summary: "1 failed", durationMs: 1500 },
    { agentId: "dev-01", taskId: "T-1", ts: 3700 },
  ),
  usage("dev-01", "T-1", 3800, 0.2),
  ev("llm.fallback", { profile: "dev", from: "google/gemini", to: "ollama/qwen", reason: "429" }, { ts: 3900 }),
  usage("dev-02", "T-2", 4000, 0.3, { provider: "google" }),
];

test("roll-ups: agent, task, sprint, provider, profile, phase; totals and cache hit rate", () => {
  const s = usageSamples(events);
  expect(rollup(s, "agent").map((r) => [r.key, Number(r.costUsd.toFixed(2))])).toEqual([
    ["arch-01", 0.5],
    ["dev-01", 0.3],
    ["dev-02", 0.3],
  ]);
  expect(rollup(s, "phase").map((r) => r.key)).toEqual(["sprint_active", "kickoff"]);
  expect(rollup(s, "provider").find((r) => r.key === "google")!.calls).toBe(2);
  expect(
    rollup(s, "sprint", (t) => (t === "T-1" ? "spr-01" : null))
      .map((r) => r.key)
      .sort(),
  ).toEqual(["(no sprint)", "spr-01"]);
  expect(rollup(s, "task").find((r) => r.key === "T-1")!.cacheHitRate).toBeCloseTo(0.3);
  expect(Number(totals(s).costUsd.toFixed(2))).toBe(1.1);
  expect(spendSeries(s, 4).reduce((a, b) => a + b, 0)).toBeCloseTo(1.1);
  expect(fallbacks(events)).toEqual([{ from: "google/gemini", to: "ollama/qwen", count: 1, lastReason: "429" }]);
  expect(toCsv(rollup(s, "agent"), "agent").split("\n")[0]).toBe(
    "agent,calls,input_tokens,cached_input_tokens,output_tokens,cost_usd,cache_hit_rate",
  );
});

test("trace: phase → task → turn → llm + tool with durations; OTLP spans and export", async () => {
  const tree = traceTree(events);
  expect(tree.map((p) => p.attrs.phase)).toEqual(["kickoff", "sprint_active"]);
  const t1 = taskTrace(tree, "T-1")[0]!;
  expect(t1.children.map((c) => c.kind)).toEqual(["turn", "turn"]);
  const tool = t1.children[0]!.children.find((c) => c.kind === "tool")!;
  expect([tool.end - tool.start, tool.attrs.ok]).toEqual([1500, false]);
  expect(renderTrace([t1]).join("\n")).toContain("tool run_tests 1500ms ✗");
  const otlp = toOtlp(tree, { projectId: "p1" }) as {
    resourceSpans: { scopeSpans: { spans: { parentSpanId?: string }[] }[] }[];
  };
  const spans = otlp.resourceSpans[0]!.scopeSpans[0]!.spans;
  expect(spans.length).toBeGreaterThan(6);
  expect(spans.filter((x) => !x.parentSpanId)).toHaveLength(2);
  let posted = "";
  const ok = await exportOtlp(tree, {
    projectId: "p1",
    endpoint: "http://collector:4318",
    fetchImpl: (async (u: string) => {
      posted = u;
      return new Response("{}");
    }) as never,
  });
  expect([ok, posted]).toEqual([true, "http://collector:4318/v1/traces"]);
  expect(await exportOtlp(tree, { projectId: "p1", endpoint: "" })).toBe(false);
});
