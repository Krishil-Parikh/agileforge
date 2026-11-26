// A2A router (P10-08): matrix, pause hold, 20-message cap, artifact spill, recording.
import { expect, test } from "bun:test";
import type { TeamMessage } from "../src/envelope.ts";
import { A2ARouter, type RouteResult, type RouterDeps, type TaskThread } from "../src/router.ts";

function memDeps(over: Partial<RouterDeps> = {}) {
  const threads = new Map<string, TaskThread & { msgs: Record<string, unknown>[] }>();
  const delivered: { to: string; body: string }[] = [];
  const artifacts: string[] = [];
  const deps: RouterDeps = {
    roleOf: (id) =>
      id === "human"
        ? "human"
        : id.startsWith("sm")
          ? "sm"
          : id.startsWith("arch")
            ? "architect"
            : id.startsWith("qa")
              ? "qa"
              : id.startsWith("ver")
                ? "verifier"
                : id.startsWith("adv")
                  ? "advisor"
                  : id.startsWith("dev")
                    ? "dev"
                    : null,
    thread: (id) => threads.get(id),
    createThread: (id, ctx, _sender, _receiver, wire) =>
      threads.set(id, {
        task_id: id,
        context_id: ctx,
        messages_json: JSON.stringify([wire]),
        artifacts_json: "[]",
        updated_at: 1,
        msgs: [wire],
      } as never),
    appendMessage: (id, wire) => {
      const t = threads.get(id)!;
      (t as never as { msgs: unknown[] }).msgs.push(wire);
      t.messages_json = JSON.stringify((t as never as { msgs: unknown[] }).msgs);
    },
    addArtifact: (id, a) => {
      const t = threads.get(id)!;
      t.artifacts_json = JSON.stringify([a]);
    },
    isPaused: () => false,
    deliver: async (to, m) => {
      delivered.push({ to, body: m.body });
      return true;
    },
    writeArtifact: (name) => {
      artifacts.push(name);
      return `.team-memory/messages/${name}`;
    },
    agentMessageCount: (t) => ((t as unknown as { msgs: unknown[] }).msgs ?? []).length,
    ...over,
  };
  return { deps, threads, delivered, artifacts };
}

const msg = (over: Partial<TeamMessage> = {}): TeamMessage => ({
  kind: "heads_up",
  from: "dev-be-01",
  to: "dev-fe-01",
  body: "renamed OrderStatus.PAID to SETTLED",
  ...over,
});

test("matrix enforces §18.4", async () => {
  const { deps } = memDeps();
  const r = new A2ARouter(deps);
  expect((await r.route(msg(), "sprint-1")).ok).toBe(true); // dev→dev same sprint (sameSprint default true)
  const { deps: d2 } = memDeps({ sameSprint: () => false });
  expect(await new A2ARouter(d2).route(msg(), "sprint-1")).toEqual({
    ok: false,
    reason: "dev→dev only within the same sprint (§18.4)",
  });
  const bad = await new A2ARouter(deps).route(msg({ from: "ver-01", to: "dev-be-01" }), "sprint-1");
  expect(bad.ok).toBe(false);
  expect((bad as { reason: string }).reason).toContain("verifier may not message dev");
  expect(
    (await new A2ARouter(deps).route(msg({ from: "human", to: "ver-01", body: "check please" }), "sprint-1")).ok,
  ).toBe(true);
});

test("paused project holds delivery; unknown sender refused", async () => {
  const { deps, threads } = memDeps({ isPaused: () => true });
  expect(await new A2ARouter(deps).route(msg(), "sprint-1")).toEqual({
    ok: false,
    reason: "project paused — delivery is held (§18.1)",
  });
  expect(threads.size).toBe(0);
  const { deps: d2 } = memDeps();
  expect((await new A2ARouter(d2).route(msg({ from: "ghost" }), "c")).ok).toBe(false);
});

test("20-message cap per agent per thread", async () => {
  const { deps, threads } = memDeps();
  const r = new A2ARouter(deps);
  let last: RouteResult | undefined;
  for (let i = 0; i < 21; i++) last = await r.route(msg({ body: `ping ${i}` }), "sprint-1");
  expect(last!.ok).toBe(false);
  expect((last as { reason: string }).reason).toContain("hit the 20-message limit");
  expect(threads.size).toBe(1); // one thread for the pair
});

test("oversized bodies spill to an artifact and are referenced", async () => {
  const { deps, artifacts, delivered } = memDeps();
  const big = msg({ body: "x".repeat(9000) });
  const r = await new A2ARouter(deps).route(big, "sprint-1");
  expect(r.ok).toBe(true);
  expect(artifacts).toHaveLength(1);
  expect(delivered[0]!.body).toContain(".team-memory/messages/");
  expect(delivered[0]!.body.length).toBeLessThan(1000);
});

test("broadcast heads-up fans out to sprint mates through the matrix (P10-10)", async () => {
  const offline = new Set(["dev-qa-02"]);
  const { deps, delivered, threads } = memDeps({
    broadcastTargets: () => ["dev-be-01", "dev-fe-01", "qa-01", "ver-01", "dev-fe-01"],
    deliver: async (to, m) => {
      if (offline.has(to)) return false;
      delivered.push({ to, body: m.body });
      return true;
    },
  });
  const r = await new A2ARouter(deps).route(msg({ to: "broadcast" }), "sprint-1");
  // Sender skipped, duplicates collapsed; a dev can't reach the verifier (§18.4) so it's filtered out.
  expect(r).toMatchObject({ ok: true, delivered: true, deliveredTo: ["dev-fe-01", "qa-01"] });
  expect(delivered.map((d) => d.to)).toEqual(["dev-fe-01", "qa-01"]);
  expect(threads.size).toBe(1); // one recorded broadcast thread, not one per recipient
});

test("broadcast records but defers fan-out; every route writes the thread", async () => {
  const { deps, threads, delivered } = memDeps();
  const r = await new A2ARouter(deps).route(msg({ to: "broadcast", body: "integrated moved to abc1234" }), "sprint-1");
  expect(r.ok === true && r.queued === true).toBe(true);
  expect(delivered).toHaveLength(0);
  const t = [...threads.values()][0]!;
  expect(JSON.parse(t.messages_json)).toHaveLength(1);
});
