// Sprint planner (P9-04, TA §16.2): velocity-driven capacity, dependency-safe pick, SME edits.
import { expect, test } from "bun:test";
import { capacityPoints, editPlan, POINTS, planSprint, type TaskCard, velocityFactor } from "../src/index.ts";

const task = (id: string, over: Partial<TaskCard> = {}): TaskCard =>
  ({
    id,
    title: `task ${id}`,
    req_ids: [],
    lane: "backend",
    depends_on: [],
    contracts: [],
    allowed_paths: [`src/${id}/**`],
    acceptance: ["works"],
    estimate: "M",
    ...over,
  }) as TaskCard;

const tasks = [
  task("T-001"),
  task("T-002", { depends_on: ["T-001"], estimate: "S" }),
  task("T-003", { depends_on: ["T-001"], estimate: "L" }),
  task("T-004", { estimate: "XL" }),
  task("T-005", { estimate: "XS" }),
];

test("velocityFactor: no history → 1; clamps; averages last 3", () => {
  expect(velocityFactor([])).toBe(1);
  expect(velocityFactor([{ sprint: 1, committed: 10, completed: 8 }])).toBe(0.8);
  expect(velocityFactor([{ sprint: 1, committed: 10, completed: 3 }])).toBe(0.5); // clamp low
  expect(velocityFactor([{ sprint: 1, committed: 4, completed: 9 }])).toBe(1.25); // clamp high
  expect(
    velocityFactor([
      { sprint: 1, committed: 10, completed: 4 },
      { sprint: 2, committed: 10, completed: 10 },
    ]),
  ).toBe(0.7);
  expect(velocityFactor([{ sprint: 1, committed: 0, completed: 0 }])).toBe(1);
});

test("capacityPoints scales with developers and velocity; floor of 3", () => {
  expect(capacityPoints(2)).toBe(8);
  expect(capacityPoints(1, [{ sprint: 1, committed: 10, completed: 6 }])).toBe(3); // 1×4×0.6=2.4 → floor 3
  expect(capacityPoints(2, [{ sprint: 1, committed: 10, completed: 8 }])).toBe(6); // 8×0.8=6.4→6
});

test("planSprint: topological pick, deps enforced, XL and over-capacity skipped with notes", () => {
  const p = planSprint({ sprint: 1, tasks, developers: 2 }); // capacity 8
  expect(p.taskIds).toEqual(["T-001", "T-002", "T-005"]); // 3+2+1=6; T-003 (5) would be 11 > 8
  expect(p.notes).toContain("T-004: XL estimate — split before planning");
  expect(p.notes.some((n) => n.startsWith("T-003:"))).toBe(true);
  expect(p.points).toBe(6);

  const carried = planSprint({ sprint: 2, tasks, developers: 3, carried: ["T-003", "T-005"] });
  expect(carried.taskIds).toEqual(["T-001", "T-002", "T-003", "T-005"]); // carried picked first, output in build order
  expect(carried.points).toBe(11);
});

test("planSprint: a finished dependency unlocks its child", () => {
  const p = planSprint({ sprint: 2, tasks, developers: 2, done: ["T-001"] });
  expect(p.taskIds).toEqual(["T-002", "T-003", "T-005"]); // 2+5+1 fits 8
});

test("editPlan: add/remove keeps deps consistent and flags capacity", () => {
  const base = planSprint({ sprint: 1, tasks, developers: 2 }); // [T-001, T-002, T-005]
  const added = editPlan(base, { tasks, add: ["T-003"] });
  expect(added.taskIds).toEqual(["T-001", "T-002", "T-005", "T-003"]);
  expect(added.points).toBe(11);
  expect(added.notes.some((n) => n.includes("exceeds capacity"))).toBe(true);
  const removed = editPlan(added, { tasks, remove: ["T-001"] });
  expect(removed.taskIds).toEqual(["T-005"]);
  expect(removed.notes.filter((n) => n.includes("dependency T-001 not in plan"))).toHaveLength(2);
});

test("point table matches TA estimates", () => {
  expect([POINTS.XS, POINTS.S, POINTS.M, POINTS.L, POINTS.XL]).toEqual([1, 2, 3, 5, 8]);
});

test("a ready task bigger than capacity is planned alone, never starved (live run: one dev, two L tasks)", () => {
  const live = [
    task("T-001", { estimate: "M" }),
    task("T-002", { depends_on: ["T-001"], estimate: "L" }),
    task("T-003", { depends_on: ["T-002"], estimate: "L" }),
  ];
  const s1 = planSprint({ sprint: 1, tasks: live, developers: 1 });
  expect(s1.taskIds).toEqual(["T-001"]);
  const s2 = planSprint({ sprint: 2, tasks: live, developers: 1, done: ["T-001"] });
  expect(s2.taskIds).toEqual(["T-002"]);
  expect(s2.notes.some((n) => n.includes("planned alone"))).toBe(true);
  const s3 = planSprint({ sprint: 3, tasks: live, developers: 1, done: ["T-001", "T-002"] });
  expect(s3.taskIds).toEqual(["T-003"]);
  // XL still needs a split, and an empty ready set stays empty
  expect(planSprint({ sprint: 1, tasks: [task("X", { estimate: "XL" })], developers: 1 }).taskIds).toEqual([]);
});
