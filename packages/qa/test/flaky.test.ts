// Flaky policy (P9-09): re-run once → mark flaky (non-blocking) → produce a fix task; stable fails block.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyFlakyPolicy, rerunCommand, runSuite } from "../src/index.ts";

test("rerunCommand scopes per runner", () => {
  expect(rerunCommand("bun", "calc.test.ts > adds")).toBe('bun test -t "adds"');
  expect(rerunCommand("vitest", "x > y")).toBe('npx vitest run -t "y"');
  expect(rerunCommand("pytest", "test_mod > test_b")).toBe('python -m pytest -k "test_b"');
});

test("a genuinely flaky test is marked flaky, unblocks, and opens a fix task", async () => {
  // Deterministic flake: the test fails when .runs is absent, passes after the first touch.
  const root = mkdtempSync(join(tmpdir(), "af-flaky-"));
  const state = join(root, "n");
  writeFileSync(
    join(root, "f.test.ts"),
    'import { expect, test } from "bun:test";\nimport { existsSync, writeFileSync } from "node:fs";\n' +
      `const seen = existsSync(${JSON.stringify(state)});\nif (!seen) writeFileSync(${JSON.stringify(state)}, "1");\n` +
      'test("flaky marker", () => { expect(seen).toBe(true); });\n',
  );
  rmSync(state, { force: true });
  const run = await runSuite(root, {});
  expect(run.ok).toBe(false); // first full run: assertion fails
  const report = await applyFlakyPolicy(root, run);
  expect(report.flaky.map((f) => f.testId)).toContain("flaky marker");
  expect(report.stableFailures).toEqual([]);
  expect(report.effectiveRun.ok).toBe(true); // flaky-only failures unblock the merge
  expect(report.fixTasks[0]).toMatchObject({ lane: "qa", estimate: "S" });
  expect(report.fixTasks[0]!.title).toContain("flaky");
}, 120_000);

test("a stable failure stays blocking; reruns=0 disables the policy", async () => {
  const root = mkdtempSync(join(tmpdir(), "af-flaky-"));
  writeFileSync(
    join(root, "b.test.ts"),
    'import { expect, test } from "bun:test";\ntest("always bad", () => expect(1).toBe(2));\n',
  );
  const run = await runSuite(root, {});
  expect(run.ok).toBe(false);
  const off = await applyFlakyPolicy(root, run, { reruns: 0 });
  expect(off.flaky).toEqual([]);
  expect(off.stableFailures).toEqual(["always bad"]);
  expect(off.effectiveRun.ok).toBe(false);
  const on = await applyFlakyPolicy(root, run);
  expect(on.stableFailures).toEqual(["always bad"]);
  expect(on.effectiveRun.ok).toBe(false);
}, 180_000);

test("flaky marking is a no-op when the suite already passed", async () => {
  const root = mkdtempSync(join(tmpdir(), "af-flaky-"));
  writeFileSync(
    join(root, "g.test.ts"),
    'import { expect, test } from "bun:test";\ntest("green", () => expect(2).toBe(2));\n',
  );
  const run = await runSuite(root, {});
  expect(run.ok).toBe(true);
  const out = await applyFlakyPolicy(root, run);
  expect(out.flaky).toEqual([]);
  expect(out.effectiveRun.ok).toBe(true);
}, 120_000);
