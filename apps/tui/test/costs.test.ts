// P12-03: sparkline scaling/downsampling/ascii, budget bars, CSV of the costs view.
import { expect, test } from "bun:test";
import { bar, sparkline } from "../src/components/Sparkline.ts";
import { type CostsView, costsCsv } from "../src/screens/Costs.tsx";

test("sparkline scales to the max, downsamples by summing, has an ASCII mode", () => {
  expect(sparkline([0, 1, 2, 4])).toBe("▁▃▅█");
  expect(sparkline([0, 0, 0])).toBe("▁▁▁");
  expect(sparkline([1, 1, 1, 1, 4, 4], { width: 3 })).toBe("▃▃█");
  expect(sparkline([0, 4], { ascii: true })).toBe("_@");
});

test("budget bar clamps at 100% and handles a zero cap", () => {
  expect(bar(5, 10, 10)).toBe("[█████░░░░░] 50%");
  expect(bar(15, 10, 4)).toBe("[████] 100%");
  expect(bar(1, 0, 4, true)).toBe("[....] 0%");
});

test("CSV escapes keys and keeps the column order", () => {
  const row = { calls: 2, inputTokens: 10, cachedInputTokens: 5, outputTokens: 3, costUsd: 0.5, cacheHitRate: 0.5 };
  const v = {
    by: "task",
    rows: [{ key: 'T-1 "a,b"', ...row }],
    total: { key: "total", ...row },
    series: [],
    fallbacks: [],
    budgets: {
      project_usd: 40,
      per_sprint_usd: 10,
      advisor_calls_per_sprint: 6,
      spentProjectUsd: 0,
      spentSprintUsd: 0,
    },
  } as CostsView;
  expect(costsCsv(v)).toBe(
    'task,calls,input_tokens,cached_input_tokens,output_tokens,cost_usd\n"T-1 ""a,b""",2,10,5,3,0.500000',
  );
});
