// P12-13: one sprint fixture folded through the reducer, then every screen rendered from that state.
// Part 1 pins the state slice each screen reads; part 2 renders every registered screen (no throw, real content).
import { expect, test } from "bun:test";
import type { DaemonClient } from "@agileforge/events";
import { testRender } from "@opentui/solid";
import type { JSX } from "solid-js";
import { createApp } from "../src/app.ts";
import { SCREENS } from "../src/screens/index.tsx";
import { fromSnapshot, reduceAll } from "../src/store/project-store.ts";
import { EVENTS, SNAPSHOT } from "./fixtures/sprint.ts";

const folded = () => reduceAll(fromSnapshot(SNAPSHOT), EVENTS);

test("reducer slices per screen from the sprint fixture", () => {
  const s = folded();
  const agent = (id: string) => s.snapshot!.agents.find((a) => a.id === id)!;
  // mission control / header
  expect(s.snapshot!.project.spentUsd).toBeCloseTo(2.75);
  expect(s.lastSeq).toBe(SNAPSHOT.lastSeq + EVENTS.length);
  // agents + agent detail: mode, tokens, tool rows (c3 still running), steering message kept in the log
  expect(agent("dev-be-01")).toMatchObject({ mode: "debugging", tokensIn: 1200, tokensCached: 400, tokensOut: 150 });
  expect([...s.tools.values()].map((t) => [t.callId, t.ok ?? "running"])).toEqual([
    ["c1", true],
    ["c2", true],
    ["c3", "running"],
  ]);
  expect(s.events.some((e) => e.type === "agent.message")).toBe(true);
  // board
  expect(s.snapshot!.tasks.find((t) => t.id === "T-003")!.stage).toBe("working");
  // diff viewer
  expect(s.diffs.map((d) => [d.path, d.added, d.removed, d.agentId, d.taskId])).toEqual([
    ["api/orders.py", 2, 1, "dev-be-01", "T-002"],
  ]);
  // approvals
  expect(s.snapshot!.approvals.map((a) => [a.id, a.status, a.blocking])).toEqual([["apr_1", "pending", true]]);
  // crashed agent (roster / nav / inspector)
  expect(agent("qa-01").status).toBe("error");
  // replay after reconnect changes nothing
  expect(reduceAll(s, EVENTS)).toBe(s);
});

const fixtureApi = {
  endpoint: { url: "http://127.0.0.1:1", token: "t" },
  get: async (path: string) => {
    if (path.endsWith("/state")) return SNAPSHOT;
    if (path === "/projects") return [{ ...SNAPSHOT.project }];
    throw new Error(`no fixture for ${path}`); // screens must survive a failing fetch (§7.5)
  },
  post: async () => ({}),
  follow: async (_id: string, _after: number, onEvent: (e: unknown) => void) => {
    for (const e of EVENTS) onEvent(e);
  },
} as unknown as DaemonClient;

const EXPECT: Record<string, string> = {
  mission: "T-002",
  agents: "dev-be-01",
  agent_detail: "use the v2 schema",
  board: "orders page",
  diffs: "api/orders.py",
  approvals: "install docker",
  costs: "$",
  timeline: "after kickoff",
};

for (const [id, def] of Object.entries(SCREENS)) {
  test(`screen ${id} renders from the fixture`, async () => {
    const app = createApp(fixtureApi, () => {});
    await app.openProject("p1");
    app.setSelectedAgent("dev-be-01");
    await Bun.sleep(60); // one frame batch
    const t = await testRender(() => def.render(app) as JSX.Element, { width: 170, height: 44 });
    await Bun.sleep(30);
    await t.renderOnce();
    const frame = t.captureCharFrame();
    t.renderer.destroy();
    expect(frame.trim().length).toBeGreaterThan(0);
    if (EXPECT[id]) expect(frame).toContain(EXPECT[id]!);
  });
}

test("integrated health: latest integrated QA run wins, otherwise gated; no sha → dash", async () => {
  const { integratedHealth } = await import("../src/store/selectors.ts");
  const run = (target: string, failed: number) =>
    ({ type: "qa.run_completed", payload: { runId: "r", target, passed: 9, failed, durationMs: 1 } }) as never;
  expect(integratedHealth([], null).label).toBe("integrated —");
  expect(integratedHealth([], "abc1234ff").label).toBe("integrated abc1234 ✓ gated");
  expect(integratedHealth([run("integrated@abc1234", 2), run("af/T-9", 5)], "abc1234")).toEqual({
    label: "integrated abc1234 ✕ 2 failing",
    tone: "danger",
  });
});

test("the full shell works at 120 × 36 from the fixture: header health, nav, main, command bar", async () => {
  const { AppShell } = await import("../src/layout/AppShell.tsx");
  const app = createApp(fixtureApi, () => {});
  await app.openProject("p1");
  await Bun.sleep(60);
  const t = await testRender(
    () => (
      <AppShell
        app={app}
        screenTitle="Mission control"
        main={SCREENS.mission!.render(app) as JSX.Element}
        inspectorOverlay={false}
        mode="none"
        hints={[["q", "quit"]]}
        onSubmit={() => {}}
        onCancel={() => {}}
      />
    ),
    { width: 120, height: 36 },
  );
  await Bun.sleep(30);
  await t.renderOnce();
  const frame = t.captureCharFrame();
  t.renderer.destroy();
  expect(frame).not.toContain("Terminal too small");
  expect(frame).toContain("integrated abc1234");
  expect(frame).toContain("commerce-insights");
  expect(frame).toContain("T-002");
});
