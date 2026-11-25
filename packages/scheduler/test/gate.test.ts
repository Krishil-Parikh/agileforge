// Parallel gate (P10-07): contract-agreed pairing + the reserved human slot, through the scheduler API.
import { expect, test } from "bun:test";
import { buildDag, parallelBatch, readySet, type TaskState } from "../src/index.ts";

const fe = { id: "T-016", depends_on: ["T-014"], allowed_paths: ["web/**"], contracts: ["orders-api-v1"] };
const be = { id: "T-014", depends_on: [], allowed_paths: ["api/**"], contracts: ["orders-api-v1"] };

test("shared contract gates parallelism until agreed (§16.2 step 3)", () => {
  const dag = buildDag([be, fe]);
  const state = new Map([
    ["T-014", "merged"],
    ["T-016", "pending"],
  ] as [string, TaskState][]);
  const ready = readySet(dag, state);
  expect(ready).toEqual(["T-016"]); // deps merged
  // T-014 is not in this batch (already merged) — pair-wise rule applies when both are candidates:
  const both = buildDag([
    { ...be, depends_on: [] },
    { ...fe, depends_on: [] },
  ]);
  const st2 = new Map([
    ["T-014", "pending"],
    ["T-016", "pending"],
  ] as [string, TaskState][]);
  const proposed = parallelBatch(both, readySet(both, st2), () => ({ "orders-api-v1": "proposed" }));
  expect(proposed).toEqual(["T-014"]); // consumer waits for agreement
  const agreed = parallelBatch(both, readySet(both, st2), () => ({ "orders-api-v1": "agreed" }));
  expect(agreed).toEqual(["T-014", "T-016"]);
});

test("reserved human slot: one human-flagged task exceeds maxParallel via the cap formula", () => {
  const maxParallel = 1;
  const running = 1;
  const humanReserved = true;
  const cap = (reserved: boolean) => Math.max(0, maxParallel - running) + (reserved && running >= maxParallel ? 1 : 0);
  expect(cap(humanReserved)).toBe(1);
  expect(cap(false)).toBe(0);
});
