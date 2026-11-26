// P10-14: parallel lanes, contract edges, and the agent inspector's lease/contract lines.
import { expect, test } from "bun:test";
import { contractEdges, type LaneNode, laneLines } from "../src/components/DagView.ts";
import { contractLines, leaseLines } from "../src/util/agent-work.ts";

const nodes: LaneNode[] = [
  { id: "T-1", title: "orders api", dependsOn: [], stage: "working", lane: "backend", contracts: ["orders-api"] },
  {
    id: "T-2",
    title: "orders page",
    dependsOn: ["T-1"],
    stage: "working_queued",
    lane: "frontend",
    contracts: ["orders-api"],
  },
  { id: "T-3", title: "orders db", dependsOn: [], stage: "done", lane: "backend", contracts: [] },
];

test("lanes: one block per lane; cross-lane deps become ↖ markers, in-lane deps keep columns", () => {
  const lines = laneLines(nodes, 80);
  expect(lines[0]).toStartWith("── backend (2)");
  expect(lines.some((l) => l.includes("T-1 ▶") && l.includes("T-3 ✓"))).toBe(false); // same layer → two rows
  expect(lines.filter((l) => l.startsWith("  T-"))).toHaveLength(3);
  const fe = lines.findIndex((l) => l.startsWith("── frontend (1)"));
  expect(fe).toBeGreaterThan(0);
  expect(lines[fe + 1]).toContain("T-2 ○ ↖T-1");
});

test("contract edges show version, status and the tasks on each side", () => {
  expect(contractEdges(nodes, [{ name: "orders-api", version: 2, status: "agreed" }])).toEqual([
    "⇄ orders-api v2 = agreed: T-1 (backend) ↔ T-2 (frontend)",
  ]);
  expect(contractEdges(nodes, [])).toEqual(["⇄ orders-api not proposed: T-1 (backend) ↔ T-2 (frontend)"]);
});

test("inspector: own leases with time left; owned vs consumed contracts", () => {
  const now = 1_000_000;
  expect(
    leaseLines(
      "dev-be",
      [
        {
          taskId: "T-1",
          agentId: "dev-be",
          pattern: "src/api/**",
          mode: "exclusive_write",
          expiresAt: now + 25 * 60_000,
        },
        { taskId: "T-2", agentId: "dev-fe", pattern: "web/**", mode: "exclusive_write", expiresAt: now },
      ],
      now,
    ),
  ).toEqual(["w src/api/**  T-1 · 25m left"]);
  const cs = [
    {
      id: "c",
      name: "orders-api",
      kind: "api_contract",
      version: 2,
      status: "agreed",
      ownerAgentId: "dev-be",
      consumerAgentIds: ["dev-fe"],
    },
  ];
  expect(contractLines("dev-be", cs)).toEqual(["→ orders-api v2 agreed · to dev-fe"]);
  expect(contractLines("dev-fe", cs)).toEqual(["← orders-api v2 agreed · from dev-be"]);
  expect(contractLines("qa-01", cs)).toEqual([]);
});
