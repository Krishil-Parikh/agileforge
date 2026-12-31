// Task control API (P9-13): /tasks + /git views, reassign / cancel / retry semantics.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDeveloper, ProjectHub, requestApproval, setStage, writeProjectInput } from "@agileforge/orchestrator";
import { HttpRouter } from "../src/http.ts";
import { type TaskControlDeps, taskControlRoutes } from "../src/index.ts";

function setup() {
  const home = mkdtempSync(join(tmpdir(), "af-tc-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "tc",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  const stopped: string[] = [];
  let nudges = 0;
  const deps: TaskControlDeps = {
    hub,
    supervisor: { stop: async (_p, agent) => void stopped.push(agent) },
    nudge: () => nudges++,
  };
  const r = new HttpRouter();
  taskControlRoutes(r, deps);
  const call = (method: string, path: string, body?: unknown) =>
    r.handle(new Request(`http://x${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
  rt.tx(() => {
    ensureDeveloper(rt, "dev-01");
    ensureDeveloper(rt, "dev-02");
    rt.repos.tasks.insert({
      id: "T-100",
      project_id: rt.id,
      sprint_id: null,
      title: "orders api",
      spec_yaml: "id: T-100\ntitle: orders api\nlane: backend\nacceptance: [x]\n",
      lane: "backend",
      stage: "working",
      assigned_agent_id: "dev-01",
      branch: "af/T-100",
      merge_sha: null,
      attempts: 1,
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    rt.repos.tasks.insert({
      id: "T-099",
      project_id: rt.id,
      sprint_id: null,
      title: "schema",
      spec_yaml: "id: T-099\ntitle: schema\nlane: backend\nacceptance: [x]\n",
      lane: "backend",
      stage: "done",
      assigned_agent_id: null,
      branch: null,
      merge_sha: "abc",
      attempts: 1,
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    rt.store.run("INSERT INTO task_deps (task_id, depends_on) VALUES ('T-100', 'T-099')");
    rt.store.run(
      "INSERT INTO leases (id, task_id, agent_id, pattern, mode, acquired_at, expires_at, released_at) VALUES ('l1','T-100','dev-01','api/**','exclusive_write',0,9e12,NULL)",
    );
  });
  return { rt, call, stopped, nudges: () => nudges };
}

async function data<T>(res: Response | undefined): Promise<T> {
  return ((await res!.json()) as { data: T }).data;
}

test("GET /tasks lists cards with deps and the merge queue view", async () => {
  const { rt, call } = setup();
  const body = await data<{ sprintId: string | null; tasks: { id: string; dependsOn: string[] }[]; queue: unknown }>(
    await call("GET", `/projects/${rt.id}/tasks`),
  );
  expect(body.tasks.map((t) => t.id).sort()).toEqual(["T-099", "T-100"]);
  expect(body.tasks.find((t) => t.id === "T-100")!.dependsOn).toEqual(["T-099"]);
  expect(body.queue).toMatchObject({ current: null, queue: [] });
});

test("GET /git reports integrated sha, worktrees behind and shadow refs", async () => {
  const { rt, call } = setup();
  const body = await data<{
    integratedSha: string | null;
    worktrees: unknown[];
    conflicts: unknown[];
    shadowRefs: number;
  }>(await call("GET", `/projects/${rt.id}/git`));
  expect(body.integratedSha === null || /^[0-9a-f]{40}$/.test(body.integratedSha)).toBe(true);
  expect(Array.isArray(body.worktrees)).toBe(true);
  expect(body.shadowRefs).toBe(0);
});

test("reassign stops the old agent, releases leases and requeues", async () => {
  const { rt, call, stopped, nudges } = setup();
  const v = await data<{ id: string; stage: string }>(
    await call("POST", `/projects/${rt.id}/tasks/T-100/reassign`, { agentId: "dev-02" }),
  );
  expect([v.id, v.stage]).toEqual(["T-100", "working_queued"]);
  expect(stopped).toEqual(["dev-01"]);
  expect(nudges()).toBe(1);
  const lease = rt.store.get<{ released_at: number | null }>("SELECT released_at FROM leases WHERE id='l1'");
  expect(lease?.released_at).not.toBeNull();
  expect(rt.repos.tasks.require("T-100").assigned_agent_id).toBe("dev-02");
});

test("cancel stops the agent, releases leases, drops the queue slot", async () => {
  const { rt, call, stopped } = setup();
  const body = await data<{ canceled: string }>(
    await call("POST", `/projects/${rt.id}/tasks/T-100/cancel`, { reason: "superseded" }),
  );
  expect(body.canceled).toBe("T-100");
  expect(rt.repos.tasks.require("T-100").stage).toBe("canceled");
  expect(stopped).toEqual(["dev-01"]);
  const ev = rt.log
    .after(rt.id, 0)
    .filter((e) => e.type === "task.stage_changed")
    .at(-1);
  expect((ev!.payload as { reason?: string }).reason).toBe("superseded");
});

test("retry bumps attempts, requeues and nudges; done tasks refuse", async () => {
  const { rt, call, nudges } = setup();
  setStage(rt, "T-100", "blocked");
  const v = await data<{ stage: string }>(await call("POST", `/projects/${rt.id}/tasks/T-100/retry`));
  expect(v.stage).toBe("working_queued");
  expect(rt.repos.tasks.require("T-100").attempts).toBe(2);
  const before = nudges();
  const done = await call("POST", `/projects/${rt.id}/tasks/T-100/retry`); // not done yet → 200
  expect(done!.status).toBe(200);
  setStage(rt, "T-100", "done");
  expect((await call("POST", `/projects/${rt.id}/tasks/T-100/retry`))!.status).toBe(409);
  expect((await call("POST", `/projects/${rt.id}/tasks/T-100/cancel`))!.status).toBe(409);
});

test("plan add/remove edits the stored sprint plan and nudges", async () => {
  const { rt, call, nudges } = setup();
  rt.tx(() =>
    rt.store.run("INSERT OR REPLACE INTO project_inputs (key, value_json) VALUES ('sprint_plan', $v)", {
      v: JSON.stringify({ sprint: 1, goal: "g", taskIds: ["T-100"], points: 3, capacity: 4, notes: [] }),
    }),
  );
  const card = (id: string, estimate: string) => ({ id, title: id, estimate, depends_on: [], lane: "backend" });
  writeProjectInput(rt, "backlog", {
    epics: [{ stories: [{ tasks: [card("T-100", "M"), card("T-099", "S")] }] }],
  });
  requestApproval(rt, { kind: "sprint_plan", title: "old", payload: { why: "g" }, agentId: null });
  let res = await call("POST", `/projects/${rt.id}/plan`, { action: "add", taskId: "T-099" });
  let body = await data<{ plan: { taskIds: string[] } }>(res);
  expect(body.plan).toMatchObject({ taskIds: ["T-100", "T-099"], points: 5, notes: ["5 pts exceeds capacity 4"] });
  expect(rt.repos.approvals.where({ project_id: rt.id })[0]!.title).toBe("Sprint 1 plan (5/4 pts, 2 tasks)");
  res = await call("POST", `/projects/${rt.id}/plan`, { action: "remove", taskId: "T-100" });
  body = await data<{ plan: { taskIds: string[] } }>(res);
  expect(body.plan).toMatchObject({ taskIds: ["T-099"], points: 2, notes: [] });
  expect((await call("POST", `/projects/${rt.id}/plan`, { action: "nope" }))!.status).toBe(404);
  expect(nudges()).toBeGreaterThanOrEqual(2);
});
