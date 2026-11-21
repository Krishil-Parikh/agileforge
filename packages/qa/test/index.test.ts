import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSuite } from "../src/index.ts";

test("runSuite detects bun tests and reports per-test results", async () => {
  const root = mkdtempSync(join(tmpdir(), "af-qa-proj-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x", scripts: { test: "bun test" } }));
  writeFileSync(
    join(root, "a.test.ts"),
    `import {test, expect} from "bun:test";\ntest("adds", () => expect(1+1).toBe(2));\ntest("fails", () => expect(1).toBe(2));\n`,
  );
  const r = await runSuite(root);
  expect(r.runner).toBe("bun");
  expect(r.ok).toBe(false);
  expect(r.passed).toBe(1);
  expect(r.failed).toBe(1);
}, 60_000);

test("no runner → ok with an explanation", async () => {
  const r = await runSuite(mkdtempSync(join(tmpdir(), "af-qa-empty-")));
  expect(r).toMatchObject({ ok: true, runner: null });
});
