// The gateway end to end against a fake daemon: who may call it, what it forwards, the live workspace and commands.
import { afterEach, expect, test } from "bun:test";
import { serveGateway } from "../src/index.ts";
import { daemonUrl } from "../src/proxy.ts";
import { ev, fakeDaemon, PROJECT } from "./fake-daemon.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

function start(...args: Parameters<typeof fakeDaemon>) {
  const daemon = fakeDaemon(...args);
  const gw = serveGateway({ client: daemon.client, port: 0, dist: "/nowhere" });
  cleanup.push(daemon.stop, gw.stop);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(gw.url + path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...headers },
    });
  const command = (body: Record<string, unknown>) =>
    post(`/workspace/${PROJECT}/commands`, { workspaceId: PROJECT, ...body });
  return { daemon, gw, post, command };
}

test("only this machine's own pages may call it", async () => {
  const { gw, daemon, post } = start([]);
  const get = (headers: Record<string, string>) => fetch(`${gw.url}/api/projects`, { headers });
  expect((await get({ host: "evil.example" })).status).toBe(403);
  expect((await get({ origin: "https://evil.example" })).status).toBe(403);
  expect((await get({ origin: "null" })).status).toBe(403);
  expect((await get({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" })).status).toBe(403);
  expect((await post(`/api/projects/${PROJECT}/pause`, {}, { "content-type": "text/plain" })).status).toBe(415);
  expect(daemon.calls).toEqual([]);
  expect((await post(`/api/projects/${PROJECT}/pause`, {}, { origin: gw.url })).status).toBe(200);
  expect(daemon.calls[0]).toMatchObject({ path: `/projects/${PROJECT}/pause`, auth: "Bearer secret-token" });
});

test("the token only ever goes to the daemon, and closed routes stay closed", async () => {
  const { gw, daemon, post } = start([]);
  for (const path of [
    "//evil.example/x",
    "/\\evil.example/x",
    "/shutdown",
    "/%73hutdown",
    "/internal/x",
    "/llm/v1",
    "/a/../shutdown",
    "",
  ])
    expect(daemonUrl(daemon.client, path, "")).toBeNull();
  expect(daemonUrl(daemon.client, "/projects/a%2Fb/state", "?x=1")?.href).toBe(
    `${daemon.client.endpoint.url}/projects/a%2Fb/state?x=1`,
  );
  expect((await post("/api/shutdown", {})).status).toBe(404);
  expect((await fetch(`${gw.url}/api//evil.example/x`)).status).toBe(404);
  expect(daemon.calls).toEqual([]);
});

test("snapshot, then live changes as events with a rising version", async () => {
  const { gw, daemon } = start([ev("project.phase_changed", { from: "sprint_planning", to: "sprint_active" })]);
  const snap = (await (await fetch(`${gw.url}/workspace/${PROJECT}/snapshot`)).json()) as {
    version: number;
    phaseId: string;
    agents: { id: string }[];
  };
  expect(snap.phaseId).toBe("build");
  expect(snap.agents.map((a) => a.id)).toEqual(["agent-sm", "agent-dev-01", "sme-01"]);

  const res = await fetch(`${gw.url}/workspace/${PROJECT}/events`);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = dec.decode((await reader.read()).value);
  daemon.push(ev("git.merged", { taskId: "T-1", integratedSha: "abcdef123" }, "dev-01", "T-1"));
  while (!buf.includes("metrics.updated")) buf += dec.decode((await reader.read()).value);
  await reader.cancel();
  const events = [...buf.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!));
  expect(events.find((e) => e.type === "message.created").payload.text).toBe("Done: T-1");
  expect(events.find((e) => e.type === "agent.updated").payload.terminal.at(-1)).toContain("merged T-1");
  expect(events.every((e) => e.version > snap.version)).toBe(true);
});

test("commands: answers, directives and starts reach the right daemon route", async () => {
  const task = { id: "T-1", title: "x", stage: "working", assignedAgentId: "dev-01" };
  const { daemon, command } = start([], { tasks: [task] });
  daemon.approvals.push(
    { id: "a1", kind: "privileged_shell", title: "run", status: "pending", payload: {}, createdAt: 1 },
    {
      id: "a2",
      kind: "env_install",
      title: "install",
      status: "pending",
      createdAt: 1,
      payload: {
        options: [
          { id: "install", label: "Install" },
          { id: "skip", label: "Skip it" },
        ],
      },
    },
  );
  const answer = (questionId: string, directive: string) =>
    command({ type: "sme.directive.submit", questionId, directive });
  await answer("a1", "Decline: too risky");
  await answer("a2", "Skip it");
  await answer("a1", "use a venv instead");
  expect(daemon.posts().map((c) => c.body)).toEqual([
    { decision: "rejected", response: { text: "too risky" } },
    { decision: "skipped", response: { option: "skip" } },
    { decision: "answered", response: { text: "use a venv instead" } },
  ]);
  expect((await answer("nope", "Approve")).status).toBe(404);

  await command({ type: "sme.directive.submit", directive: "keep the API stable" });
  expect(daemon.posts().at(-1)).toMatchObject({
    path: `/projects/${PROJECT}/agents/dev-01/message`,
    body: { text: "keep the API stable" },
  });
  await command({ type: "agent.task.reassign", agentId: "agent-dev-01", task: "T-1 x" });
  expect(daemon.posts().at(-1)).toMatchObject({
    path: `/projects/${PROJECT}/tasks/T-1/reassign`,
    body: { agentId: "dev-01" },
  });
  expect((await command({ type: "prd.accept" })).status).toBe(409);
  expect((await command({ type: "phase.advance", phaseId: "ship" })).status).toBe(409);
});

test("a project that was not started starts; an unheard directive is refused, not swallowed", async () => {
  const { daemon, command } = start([], { phase: "initializing", started: false });
  expect((await command({ type: "sme.directive.submit", directive: "hello" })).status).toBe(409);
  expect((await command({ type: "sprint.start", brief: "x" })).status).toBe(200);
  expect(daemon.posts().map((c) => c.path)).toEqual([`/projects/${PROJECT}/start`]);
});
