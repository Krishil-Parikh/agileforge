import { afterAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient, type ProjectSummary } from "@agileforge/events";
import { startDaemon } from "../src/index.ts";

const home = mkdtempSync(join(tmpdir(), "af-daemon-"));
const d = await startDaemon({ home, register: false });
const client = new DaemonClient({ url: d.info.url, token: d.info.token });
afterAll(() => d.stop());

test("rejects requests without the bearer token", async () => {
  const r = await fetch(`${d.info.url}/projects`);
  expect(r.status).toBe(401);
});

test("create project → list → state → events → live stream", async () => {
  const created = await client.post<ProjectSummary>("/projects", {
    name: "todo-cli",
    problemStatement: "A CLI todo app",
    source: { type: "greenfield" },
  });
  expect(created.badge).toBe("SETUP");
  const list = await client.get<ProjectSummary[]>("/projects");
  expect(list.map((p) => p.id)).toContain(created.id);
  const events = await client.events(created.id, 0);
  expect(events[0]?.type).toBe("project.created");

  const ac = new AbortController();
  const live: string[] = [];
  const follow = client.follow(created.id, events.at(-1)!.seq, (e) => live.push(e.type), { signal: ac.signal });
  const rt = d.ctx.hub.get(created.id);
  await Bun.sleep(100);
  rt.tx(() => rt.emit({ type: "project.paused", payload: { reason: "test" } }));
  for (let i = 0; i < 40 && !live.length; i++) await Bun.sleep(25);
  ac.abort();
  await follow;
  expect(live).toEqual(["project.paused"]);
});

test("unimplemented TA §26 routes answer 501, unknown routes 404, bad input 400", async () => {
  // /git landed in P9-13 and /costs in P12-02 (404 for unknown projects); /graph/query is still a stub.
  const r1 = await fetch(`${d.info.url}/projects/x/graph/query`, {
    headers: { authorization: `Bearer ${d.info.token}` },
  });
  expect(r1.status).toBe(501);
  const r1c = await fetch(`${d.info.url}/projects/x/costs`, { headers: { authorization: `Bearer ${d.info.token}` } });
  expect(r1c.status).toBe(404);
  const r1b = await fetch(`${d.info.url}/projects/x/git`, { headers: { authorization: `Bearer ${d.info.token}` } });
  expect(r1b.status).toBe(404);
  const r2 = await fetch(`${d.info.url}/nope`, { headers: { authorization: `Bearer ${d.info.token}` } });
  expect(r2.status).toBe(404);
  const r3 = await fetch(`${d.info.url}/projects`, {
    method: "POST",
    headers: { authorization: `Bearer ${d.info.token}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "" }),
  });
  expect(r3.status).toBe(400);
});

test("env report includes toolchain and llm status", async () => {
  const env = await client.get<{ checks: Array<{ id: string }>; llm: { embedder: { tier: string } } }>("/env");
  expect(env.checks.some((c) => c.id === "git")).toBe(true);
  expect(typeof env.llm.embedder.tier).toBe("string");
}, 120_000);

test("llm proxy endpoint requires a token", async () => {
  const r = await fetch(`${d.info.url}/llm/embedder`);
  expect(r.status).toBe(401);
});

test("malformed task card YAML is a 400, not a 500", async () => {
  const created = await client.post<ProjectSummary>("/projects", {
    name: "bad-yaml",
    problemStatement: "x",
    source: { type: "greenfield" },
  });
  const r = await fetch(`${d.info.url}/projects/${created.id}/tasks/run`, {
    method: "POST",
    headers: { authorization: `Bearer ${d.info.token}`, "content-type": "application/json" },
    body: JSON.stringify({ yaml: 'id: T-1\ntitle: x\nacceptance:\n  - "a "quoted" word"\n' }),
  });
  expect(r.status).toBe(400);
});
