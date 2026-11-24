// Candidate QA gate (P9-07): suite + acceptance mapping + contract commands, structured report.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findTest, runCandidateQa } from "../src/index.ts";

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "af-qa-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const PASSING = {
  "calc.test.ts": 'import { expect, test } from "bun:test";\ntest("adds", () => expect(1 + 2).toBe(3));\n',
};

test("findTest matches exact and suffix ids", () => {
  const tests = [{ id: "calc.test.ts > adds", status: "passed" as const }];
  expect(findTest(tests, "calc.test.ts > adds")).toBeTruthy();
  expect(findTest(tests, "adds")).toBeTruthy();
  expect(findTest(tests, "sub")).toBeUndefined();
});

test("suite green, acceptance by test id, contract command exit 0", async () => {
  const r = await runCandidateQa(repo(PASSING), {
    acceptance: [{ reqId: "REQ-001", testId: "adds" }],
    contracts: [{ name: "orders-api", command: "exit 0" }],
  });
  expect(r.ok).toBe(true);
  expect(r.results.map((x) => [x.kind, x.ok])).toEqual([
    ["suite", true],
    ["acceptance", true],
    ["contract", true],
  ]);
  expect(r.failing).toEqual([]);
}, 120_000);

test("missing acceptance test fails the gate with a clear detail", async () => {
  const r = await runCandidateQa(repo(PASSING), { acceptance: [{ reqId: "REQ-009", testId: "ghost_test" }] });
  expect(r.ok).toBe(false);
  const a = r.results.find((x) => x.kind === "acceptance")!;
  expect([a.name, a.ok, a.detail]).toEqual(["REQ-009 → ghost_test", false, "test not found in the run"]);
  expect(r.failing).toEqual(["acceptance:REQ-009 → ghost_test"]);
}, 120_000);

test("failing suite test and failing contract both reported", async () => {
  const r = await runCandidateQa(
    repo({ "bad.test.ts": 'import { expect, test } from "bun:test";\ntest("breaks", () => expect(1).toBe(2));\n' }),
    { contracts: [{ name: "schema", command: "exit 3" }] },
  );
  expect(r.ok).toBe(false);
  expect(r.run.failed).toBeGreaterThan(0);
  expect(r.results.find((x) => x.kind === "contract")!.ok).toBe(false);
}, 120_000);
