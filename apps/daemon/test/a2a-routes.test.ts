// A2A relay endpoints (P10-08): recording, matrix, steering, artifact spill, human vs worker-token sender.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureRepo, ProjectHub } from "@agileforge/orchestrator";
import { HttpRouter } from "../src/http.ts";
import { type A2aDeps, a2aRoutes } from "../src/index.ts";

function setup() {
  const home = mkdtempSync(join(tmpdir(), "af-a2a-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "a",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureRepo(rt);
  rt.tx(() => {
    for (const [id, role] of [
      ["dev-be-01", "developer"],
      ["dev-fe-01", "developer"],
      ["ver-01", "verifier"],
      ["sm-01", "scrum_master"],
    ] as const)
      rt.repos.agents.insert({
        id,
        project_id: rt.id,
        role,
        display_name: id,
        lane: "backend",
        skills_json: "[]",
        model_profile: "dev",
        mode: "development",
        status: "working",
        a2a_endpoint: null,
        worktree_path: null,
        session_file: "/x",
        session_leaf_id: null,
        tokens_in: 0,
        tokens_cached: 0,
        tokens_out: 0,
        cost_usd: 0,
      });
  });
  const steered: { agent: string; text: string }[] = [];
  const deps: A2aDeps = {
    hub,
    supervisor: {
      steer: async (_p, agent, text) => {
        steered.push({ agent, text });
        return true;
      },
    },
    who: (req) =>
      req.headers.get("authorization") === "Bearer dev-be-01" ? { projectId: rt.id, agentId: "dev-be-01" } : undefined,
  };
  const r = new HttpRouter();
  a2aRoutes(r, deps);
  const call = (path: string, body: unknown, token?: string) =>
    r.handle(
      new Request(`http://x${path}`, {
        method: "POST",
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body: JSON.stringify(body),
      }),
    );
  return { rt, r, steered, call };
}

const message = { kind: "heads_up", to: "dev-fe-01", body: "renamed OrderStatus.PAID to SETTLED", data: {} };

test("human message relays, records the thread, steers the recipient", async () => {
  const { rt, steered, call } = setup();
  const res = await call(`/projects/${rt.id}/messages`, { message, contextId: "sprint-1" });
  const body = (await res!.json()) as { data: { ok: boolean; taskId: string; delivered: boolean } };
  expect([res!.status, body.data.ok, body.data.delivered]).toEqual([200, true, true]);
  expect(steered[0]!.agent).toBe("dev-fe-01");
  const thread = rt.repos.a2aTasks.get(body.data.taskId);
  expect(thread).toBeTruthy();
  expect(JSON.parse(thread!.messages_json)).toHaveLength(1);
  expect(thread!.context_id).toBe("sprint-1");
});

test("worker-token relay uses the token's agent; matrix still applies", async () => {
  const { rt, call } = setup();
  const ok = await call(`/internal/projects/${rt.id}/messages`, { message, contextId: "sprint-1" }, "dev-be-01");
  expect(((await ok!.json()) as { data: { ok: boolean } }).data.ok).toBe(true);
  // verifier cannot receive from dev (§18.4)
  const bad = await call(
    `/internal/projects/${rt.id}/messages`,
    { message: { ...message, to: "ver-01" }, contextId: "sprint-1" },
    "dev-be-01",
  );
  expect(bad!.status).toBe(403);
  expect(((await bad!.json()) as { data: { reason: string } }).data.reason).toContain("may not message");
  // unknown token rejected (404 from the who guard)
  expect(
    (await call(`/internal/projects/${rt.id}/messages`, { message, contextId: "sprint-1" }, "ghost"))!.status,
  ).toBe(404);
});

test("oversized body lands as a vault artifact referenced in the wire message", async () => {
  const { rt, call } = setup();
  await call(`/projects/${rt.id}/messages`, { message: { ...message, body: "y".repeat(9000) }, contextId: "sprint-1" });
  const dir = join(rt.project.repo_path, ".team-memory", "messages");
  expect(existsSync(dir)).toBe(true);
  expect(readdirSync(dir)).toHaveLength(1);
  const thread = [...rt.repos.a2aTasks.where({ project_id: rt.id })][0]!;
  const wires = JSON.parse(thread.messages_json);
  expect(JSON.stringify(wires)).toContain(".team-memory/messages/");
  expect(wires[0].parts[0].text.length).toBeLessThan(1000);
});

test("broadcast heads-up reaches the sender's sprint mates only, through the matrix (P10-10)", async () => {
  const { rt, steered, call } = setup();
  const now = Date.now();
  rt.tx(() => {
    for (const [n, id] of [
      [1, "s1"],
      [2, "s2"],
    ] as const)
      rt.repos.sprints.insert({
        id,
        project_id: rt.id,
        number: n,
        goal: "g",
        status: "active",
        base_integrated_sha: "x",
        final_integrated_sha: null,
        started_at: now,
        completed_at: null,
      });
    for (const [id, sprint, agent] of [
      ["T-1", "s1", "dev-be-01"],
      ["T-2", "s1", "dev-fe-01"],
      ["T-3", "s1", "ver-01"],
      ["T-4", "s2", "sm-01"],
    ] as const)
      rt.repos.tasks.insert({
        id,
        project_id: rt.id,
        sprint_id: sprint,
        title: id,
        spec_yaml: "",
        lane: null,
        stage: "working",
        assigned_agent_id: agent,
        branch: null,
        merge_sha: null,
        attempts: 0,
        created_at: now,
        updated_at: now,
      });
  });
  const res = await call(
    `/internal/projects/${rt.id}/messages`,
    { message: { ...message, to: "broadcast" }, contextId: "sprint-1" },
    "dev-be-01",
  );
  const body = (await res!.json()) as { data: { ok: boolean; deliveredTo: string[] } };
  // dev-fe-01 is a sprint mate; ver-01 is too but a dev may not message a verifier; sm-01 is in sprint 2.
  expect(body.data).toMatchObject({ ok: true, deliveredTo: ["dev-fe-01"] });
  expect(steered.map((s) => s.agent)).toEqual(["dev-fe-01"]);
});
