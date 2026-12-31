// Pausing one agent is recorded, so the pages offer "Resume" (live run: a paused agent kept saying "Working").
import { expect, test } from "bun:test";
import type { ProjectRuntime } from "@agileforge/orchestrator";
import { WorkerSupervisor } from "../src/workers.ts";

test("pause and resume record the agent's status; no worker means nothing happened", async () => {
  const asked: string[] = [];
  const control = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      asked.push(new URL(req.url).pathname);
      return Response.json({ ok: true });
    },
  });
  let status = "working";
  let working = 1;
  const rt = {
    id: "p",
    tx: (f: () => unknown) => f(),
    repos: {
      agents: {
        get: () => ({ status }),
        update: (_id: string, x: { status: string }) => {
          status = x.status;
        },
      },
      tasks: { where: () => Array(working).fill({}) },
    },
  } as unknown as ProjectRuntime;
  const s = new WorkerSupervisor({ daemonUrl: () => "", registerToken: () => {}, revokeToken: () => {} });
  const worker = { rt, projectId: "p", agentId: "qa-01", token: "t", controlUrl: `http://127.0.0.1:${control.port}` };
  (s as unknown as { workers: Map<string, unknown> }).workers.set("p/qa-01", worker);

  expect(await s.pauseAgent("p", "qa-01")).toBe(true);
  expect(status).toBe("paused");
  expect(await s.resumeAgent("p", "qa-01")).toBe(true);
  expect(status).toBe("working");
  await s.pauseAgent("p", "qa-01");
  working = 0;
  await s.resumeAgents("p"); // resuming the project wakes the agents that were paused one by one, too
  expect(status).toBe("idle");
  expect(asked).toEqual(["/pause", "/resume", "/pause", "/resume"]);
  expect(await s.pauseAgent("p", "dev-01")).toBe(false);
  control.stop(true);
});
