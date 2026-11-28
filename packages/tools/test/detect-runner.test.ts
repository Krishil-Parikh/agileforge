// Live run: a new Python repo with only .py files and no config said "no test runner detected".
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectRunner } from "../src/run-tests.ts";

test("a repo with Python files and no test config runs pytest; an empty repo still has no runner", () => {
  const empty = mkdtempSync(join(tmpdir(), "af-run-"));
  expect(detectRunner(empty)).toBeNull();
  const py = mkdtempSync(join(tmpdir(), "af-run-"));
  writeFileSync(join(py, "splitter.py"), "x = 1\n");
  expect(detectRunner(py)?.name).toBe("pytest");
});
