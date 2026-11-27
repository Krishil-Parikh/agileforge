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

test("agent detail helpers: mode history, in-flight tools, timers, guarded kill (P12-07)", async () => {
  const { elapsed, inFlightTools, killDecision, modeHistory, KILL_CONFIRM_MS } = await import(
    "../src/util/agent-work.ts"
  );
  const evs = [
    {
      type: "agent.mode_changed",
      agentId: "dev-01",
      ts: 1,
      payload: { from: "development", to: "debugging", reason: "loop" },
    },
    { type: "agent.mode_changed", agentId: "dev-02", ts: 2, payload: { from: "development", to: "review" } },
    { type: "agent.mode_changed", agentId: "dev-01", ts: 3, payload: { from: "debugging", to: "development" } },
  ];
  expect(modeHistory(evs, "dev-01").map((m) => m.mode)).toEqual(["debugging", "development"]);
  const tools = [
    { agentId: "dev-01", tool: "shell", startedAt: 0 },
    { agentId: "dev-01", tool: "read", startedAt: 0, ok: true },
    { agentId: "dev-01", tool: "write", startedAt: 0, denied: "lease" },
    { agentId: "dev-02", tool: "shell", startedAt: 0 },
  ];
  expect(inFlightTools(tools, "dev-01").map((x) => x.tool)).toEqual(["shell"]);
  expect([elapsed(12_000), elapsed(185_000)]).toEqual(["12s", "3m 05s"]);
  expect(killDecision({ inFlight: 0, lastPressAt: null, now: 10 })).toBe("restart");
  expect(killDecision({ inFlight: 1, lastPressAt: null, now: 10 })).toBe("confirm");
  expect(killDecision({ inFlight: 1, lastPressAt: 10, now: 10 + KILL_CONFIRM_MS - 1 })).toBe("restart");
  expect(killDecision({ inFlight: 1, lastPressAt: 10, now: 10 + KILL_CONFIRM_MS + 1 })).toBe("confirm");
});
