// P11-09 loop detector (ported from oh-my-pi's tool-call loop guard, TA window semantics).
import { expect, test } from "bun:test";
import { LoopGuard } from "../src/index.ts";

const call = (name: string, args: unknown, id: string) => ({ name, args, id });
const ok = (id: string) => ({ callId: id, content: "ok" });

test("same tool + same args 3× within 10 turns (key order and intent ignored); other turns between are fine", () => {
  const g = new LoopGuard();
  expect(g.recordTurn([call("read", { path: "a.ts", offset: 1 }, "1")], [ok("1")])).toBeNull();
  expect(g.recordTurn([call("grep", { q: "x" }, "2")], [ok("2")])).toBeNull();
  expect(g.recordTurn([call("read", { offset: 1, path: "a.ts", intent: "look again" }, "3")], [ok("3")])).toBeNull();
  const d = g.recordTurn([call("read", { path: "a.ts", offset: 1 }, "4")], [ok("4")]);
  expect(d).toMatchObject({ kind: "repeated_tool_call", toolName: "read", count: 3 });
  // reported once per count, not every turn after
  expect(g.recordTurn([call("grep", { q: "y" }, "5")], [ok("5")])).toBeNull();
});

test("repeats spread beyond the window do not count; exempt polling never does", () => {
  const g = new LoopGuard({ window: 4 });
  g.recordTurn([call("read", { path: "a" }, "1")], [ok("1")]);
  for (let i = 0; i < 4; i++) g.recordTurn([call("grep", { q: i }, `g${i}`)], [ok(`g${i}`)]);
  g.recordTurn([call("read", { path: "a" }, "2")], [ok("2")]);
  expect(g.recordTurn([call("read", { path: "a" }, "3")], [ok("3")])).toBeNull(); // only 2 inside the window
  const p = new LoopGuard();
  for (let i = 0; i < 5; i++)
    expect(p.recordTurn([call("shell_status", { handle: "h" }, `s${i}`)], [ok(`s${i}`)])).toBeNull();
});

test("same error text 3× (line numbers folded) → repeated_error", () => {
  const g = new LoopGuard();
  const fail = (id: string, line: number) => ({
    callId: id,
    isError: true,
    content: `TypeError: x is undefined at orders.ts:${line}`,
  });
  g.recordTurn([call("run_tests", { command: "bun test" }, "1")], [fail("1", 12)]);
  g.recordTurn([call("edit", { path: "a", n: 1 }, "2")], [ok("2")]);
  g.recordTurn([call("run_tests", { command: "bun test -t x" }, "3")], [fail("3", 13)]);
  const d = g.recordTurn([call("run_tests", { command: "bun test -t y" }, "4")], [fail("4", 14)]);
  expect(d).toMatchObject({ kind: "repeated_error", toolName: "run_tests", count: 3 });
});

test("edit → re-test cycles are progress, not a loop (live run: escalated to the human)", () => {
  const { LoopGuard } = require("../src/loop-guard.ts") as typeof import("../src/loop-guard.ts");
  const g = new LoopGuard();
  const ok = [{ callId: "x", content: "FAIL · 3 passed · 1 failed" }];
  for (let i = 0; i < 5; i++) {
    expect(
      g.recordTurn([{ name: "write", args: { path: "tests/test_api.py", content: `v${i}` }, id: "w" }], []),
    ).toBeNull();
    expect(g.recordTurn([{ name: "run_tests", args: {}, id: "x" }], ok)).toBeNull();
    expect(g.recordTurn([{ name: "read", args: { path: "tests/test_api.py" }, id: "r" }], [])).toBeNull();
  }
  // without edits in between, the same call still trips at 3
  const h = new LoopGuard();
  h.recordTurn([{ name: "run_tests", args: {}, id: "x" }], ok);
  h.recordTurn([{ name: "run_tests", args: {}, id: "x" }], ok);
  expect(h.recordTurn([{ name: "run_tests", args: {}, id: "x" }], ok)?.kind).toBe("repeated_tool_call");
});
