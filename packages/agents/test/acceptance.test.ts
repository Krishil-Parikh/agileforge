// Acceptance lane + oracle guard (P9-08): scaffold naming, assertion-loss detection, hook decisions.
import { expect, test } from "bun:test";
import { acceptancePath, detectOracleChange, oracleGuard, scaffoldAcceptance } from "../src/index.ts";

const call = (tool: string, args: object) => ({ callId: "c", tool, args, mutates: true });
const EXISTING = 'import { expect, test } from "bun:test";\ntest("REQ-1 order", () => expect(create()).toBe(201));\n';

test("acceptancePath + scaffold tag every criterion with the REQ id", () => {
  expect(acceptancePath("req-1")).toBe("qa/acceptance/REQ-1.test.ts");
  const s = scaffoldAcceptance("REQ-001", "Place order", ["returns 201", "decrements stock"]);
  expect(s).toContain('test.todo("REQ-001 Place order: returns 201")');
  expect(s).toContain('test.todo("REQ-001 Place order: decrements stock")');
  expect(s.match(/test\.todo/g)).toHaveLength(2);
});

test("detectOracleChange flags lost assertion lines, ignores additions and comments", () => {
  expect(detectOracleChange(EXISTING, EXISTING).weakened).toBe(false);
  // Adding another assertion: not weakened.
  expect(detectOracleChange(EXISTING, EXISTING + 'test("x", () => expect(1).toBe(1));\n').weakened).toBe(false);
  // Removing the assertion line: weakened.
  expect(
    detectOracleChange(EXISTING, 'import { expect, test } from "bun:test";\ntest("REQ-1 order", () => {});\n').weakened,
  ).toBe(true);
  // Empty before (new file): never weakened.
  expect(detectOracleChange("", EXISTING).weakened).toBe(false);
});

test("oracleGuard: allows new/extended test files, asks on removed expectations, passes non-tests through", () => {
  const files = new Map<string, string>([
    ["qa/acceptance/REQ-1.test.ts", EXISTING],
    ["src/app.ts", "export const a = 1;"],
  ]);
  const guard = oracleGuard((p) => files.get(p) ?? null);
  // New acceptance file.
  expect(guard(call("write", { path: "qa/acceptance/REQ-2.test.ts", content: EXISTING }))).toEqual({ action: "allow" });
  // Non-test path.
  expect(guard(call("write", { path: "src/app.ts", content: "export const a = 2;" }))).toEqual({ action: "allow" });
  // Existing test file: assertion dropped → ask with test_oracle_change reason.
  const weakened = guard(
    call("write", { path: "qa/acceptance/REQ-1.test.ts", content: 'test("REQ-1 order", () => {});\n' }),
  );
  expect(weakened.action).toBe("ask");
  expect((weakened as { reason: string }).reason).toContain("test_oracle_change");
  // Existing test file: assertion added → allowed.
  expect(
    guard(
      call("write", { path: "qa/acceptance/REQ-1.test.ts", content: EXISTING + 'test("b", () => expect(2).toBe(2));' }),
    ),
  ).toEqual({ action: "allow" });
});
