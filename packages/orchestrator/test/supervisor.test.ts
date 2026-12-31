// P11-09: the six supervisor detectors and their ladders, driven from events/state with a recording action port.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, INTEGRATED } from "@agileforge/gitops";
import { ensureDeveloper, ensureRepo, ProjectHub, type SupervisorActions, superviseTick } from "../src/index.ts";

function world() {
  const rt = new ProjectHub(mkdtempSync(join(tmpdir(), "af-sup-"))).create({
    name: "s",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  for (const id of ["dev-01", "dev-02", "arch-01", "sm-01"]) ensureDeveloper(rt, id);
  rt.tx(() => {
    rt.repos.agents.update("arch-01", { role: "architect" });
    rt.repos.agents.update("sm-01", { role: "scrum_master" });
  });
  const log: string[] = [];
  const act: SupervisorActions = {
    steer: async (a, t) => (log.push(`steer ${a}: ${t.slice(0, 40)}`), true),
    restart: async (a) => void log.push(`restart ${a}`),
    pause: async (a) => (log.push(`pause ${a}`), true),
  };
  const task = (id: string, stage: string, agent: string | null, paths: string[] = []) =>
    rt.tx(() =>
      rt.repos.tasks.insert({
        id,
        project_id: rt.id,
        sprint_id: null,
        title: id,
        spec_yaml: `id: ${id}\nallowed_paths:\n${paths.map((p) => `  - ${p}`).join("\n")}\n`,
        lane: "backend",
        stage: stage as never,
        assigned_agent_id: agent,
        branch: null,
        merge_sha: null,
        attempts: 1,
        created_at: Date.now(),
        updated_at: Date.now(),
      }),
    );
  const emit = (e: Parameters<typeof rt.emit>[0]) => rt.tx(() => rt.emit(e));
  return { rt, act, log, task, emit };
}

test("loop ladder: debugging → advisor → human (one approval), one step per gap, per task", async () => {
  const { rt, act, log, task, emit } = world();
  task("T-1", "working", "dev-01");
  let clock = Date.now();
  const loopAlert = (taskId = "T-1", gapMs = 0) => {
    clock += gapMs;
    emit({
      type: "supervisor.alert",
      agentId: "dev-01",
      taskId,
      payload: { detector: "loop", severity: "warn", message: "read called 3×" },
    });
    rt.store.run("UPDATE events SET ts = $t WHERE seq = (SELECT MAX(seq) FROM events)", { t: clock });
  };
  // a burst of alerts is one loop being handled: only the first step
  loopAlert();
  loopAlert("T-1", 5_000);
  loopAlert("T-1", 5_000);
  expect((await superviseTick(rt, act)).map((x) => x.action)).toEqual(["debugging"]);
  loopAlert("T-1", 3 * 60_000);
  expect((await superviseTick(rt, act)).map((x) => x.action)).toEqual(["advisor"]);
  loopAlert("T-1", 3 * 60_000);
  loopAlert("T-1", 1_000);
  expect((await superviseTick(rt, act)).map((x) => x.action)).toEqual(["human"]);
  expect(log.filter((l) => l.startsWith("steer dev-01"))).toHaveLength(2);
  expect(rt.repos.approvals.where({ project_id: rt.id, kind: "custom_guidance" })).toHaveLength(1);
  expect(await superviseTick(rt, act)).toEqual([]); // its own alerts are not re-read as loop reports
  // the agent's next task starts at the bottom of the ladder
  task("T-2", "working", "dev-01");
  loopAlert("T-2", 10_000);
  expect((await superviseTick(rt, act)).map((x) => x.action)).toEqual(["debugging"]);
});

test("stall: ping, then restart; activity resets", async () => {
  const { rt, act, log, emit } = world();
  rt.tx(() => rt.repos.agents.update("dev-02", { status: "working" }));
  emit({ type: "agent.status_changed", agentId: "dev-02", payload: { from: "idle", to: "working" } });
  const t0 = Date.now();
  expect(await superviseTick(rt, act, t0 + 60_000)).toEqual([]);
  expect((await superviseTick(rt, act, t0 + 11 * 60_000)).map((x) => x.action)).toEqual(["ping"]);
  expect(await superviseTick(rt, act, t0 + 12 * 60_000)).toEqual([]); // waiting for the ping to work
  expect((await superviseTick(rt, act, t0 + 22 * 60_000)).map((x) => x.action)).toEqual(["restart"]);
  expect(log).toEqual([expect.stringContaining("steer dev-02"), "restart dev-02"]);
});

test("token burn pauses at > 2× the median finished task and raises budget_limit once", async () => {
  const { rt, act, log, task, emit } = world();
  task("T-1", "done", "dev-01");
  task("T-2", "done", "dev-01");
  task("T-3", "working", "dev-02");
  const usage = (t: string, usd: number) =>
    emit({
      type: "llm.usage",
      agentId: "dev-01",
      taskId: t,
      payload: {
        provider: "f",
        model: "m",
        purpose: "agent_turn",
        inputTokens: 1,
        cachedInputTokens: 0,
        outputTokens: 1,
        costUsd: usd,
      },
    });
  usage("T-1", 0.1);
  usage("T-2", 0.2);
  usage("T-3", 0.15);
  expect(await superviseTick(rt, act)).toEqual([]);
  usage("T-3", 0.09); // 0.24 > 2 × 0.1 median, but too little to stop anyone
  expect(await superviseTick(rt, act)).toEqual([]);
  usage("T-3", 0.11);
  expect((await superviseTick(rt, act)).map((x) => x.detector)).toEqual(["token_burn"]);
  expect(log).toEqual(["pause dev-02"]);
  expect(rt.repos.approvals.where({ project_id: rt.id, kind: "budget_limit" })).toHaveLength(1);
  usage("T-3", 1);
  expect(await superviseTick(rt, act)).toEqual([]);
});

test("chatter → architect; scope creep → Scrum Master; drift → review flag", async () => {
  const { rt, act, log, task, emit } = world();
  const now = Date.now();
  rt.tx(() =>
    rt.repos.a2aTasks.insert({
      task_id: "a2a:sprint-1:dev-02",
      project_id: rt.id,
      context_id: "sprint-1",
      sender: "dev-01",
      receiver: "dev-02",
      state: "working",
      messages_json: JSON.stringify(Array.from({ length: 21 }, () => ({}))),
      artifacts_json: "[]",
      reference_task_ids_json: "[]",
      created_at: now,
      updated_at: now,
    }),
  );
  task("T-5", "working", "dev-01", ["api/**"]);
  for (let i = 0; i < 3; i++)
    emit({
      type: "tool.denied",
      agentId: "dev-01",
      taskId: "T-5",
      payload: { callId: `${i}`, tool: "write", reason: "web/x.ts is outside this task's allowed paths" },
    });
  const repo = ensureRepo(rt);
  writeFileSync(join(repo, "api.ts"), "x");
  git(repo, ["add", "-A"]);
  git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "feat: x\n\nTask: T-5"]);
  git(repo, ["branch", "-f", INTEGRATED, "HEAD"]);
  emit({ type: "git.merged", agentId: "dev-01", taskId: "T-5", payload: { taskId: "T-5", integratedSha: "x" } });
  const found = await superviseTick(rt, act);
  expect(found.map((x) => x.detector).sort()).toEqual(["chatter", "drift", "scope_creep"]);
  expect(log.some((l) => l.startsWith("steer arch-01"))).toBe(true);
  expect(log.some((l) => l.startsWith("steer sm-01"))).toBe(true);
  expect(found.find((x) => x.detector === "drift")!.message).toContain("api.ts");
  expect(await superviseTick(rt, act)).toEqual([]); // each fires once
});
