// P12-08: side-by-side pairing and grouping by agent / task.
import { expect, test } from "bun:test";
import { groupEntries, parseUnified, splitRows } from "../src/components/DiffView.tsx";

const DIFF = "--- a/x.ts\n+++ b/x.ts\n@@ -1,3 +1,4 @@\n one\n-two\n+TWO\n+two-and-a-half\n three\n";

test("split rows pair deletions with their additions; context on both sides; headers span", () => {
  const rows = splitRows(parseUnified(DIFF));
  expect(rows[0]!.header?.kind).toBe("file");
  expect(rows.find((r) => r.header?.kind === "hunk")).toBeTruthy();
  const body = rows.filter((r) => !r.header);
  expect(body.map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual([
    ["one", "one"],
    ["two", "TWO"],
    [null, "two-and-a-half"],
    ["three", "three"],
  ]);
  expect(body[1]!.right!.newNo).toBe(2);
});

test("group by agent or task, newest group first; null → (none)", () => {
  const e = [
    { agentId: "dev-01", taskId: "T-1", ts: 1 },
    { agentId: "dev-02", taskId: "T-2", ts: 5 },
    { agentId: "dev-01", taskId: null, ts: 3 },
  ];
  expect(groupEntries(e, "agent").map((g) => [g.group, g.entries.length])).toEqual([
    ["dev-02", 1],
    ["dev-01", 2],
  ]);
  expect(groupEntries(e, "task").map((g) => g.group)).toEqual(["T-2", "(none)", "T-1"]);
  expect(groupEntries(e, null)).toEqual([{ group: "", entries: e }]);
});
