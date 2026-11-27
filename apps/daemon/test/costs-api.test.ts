// P12-02: /costs roll-ups + trace, CSV export, /budget set and the per-project budget precedence.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectiveBudgets, ensureDeveloper, ProjectHub, writeProjectInput } from "@agileforge/orchestrator";
import { costsRoutes } from "../src/costs-api.ts";
import { HttpRouter } from "../src/http.ts";

const DEFAULTS = { project_usd: 40, per_sprint_usd: 10, advisor_calls_per_sprint: 6 };

test("costs, csv, budget set; budgets: override > wizard > defaults", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-costs-")));
  const rt = hub.create({
    name: "c",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureDeveloper(rt, "dev-01");
  rt.tx(() => {
    for (const [agentId, taskId, cost, provider] of [
      ["dev-01", "T-1", 0.25, "ollama"],
      ["dev-01", "T-1", 0.5, "google"],
    ] as const)
      rt.emit({
        type: "llm.usage",
        agentId,
        taskId,
        payload: {
          provider,
          model: "m",
          profile: "dev",
          purpose: "agent_turn",
          inputTokens: 100,
          cachedInputTokens: 50,
          outputTokens: 10,
          costUsd: cost,
        },
      });
    rt.emit({
      type: "tool.started",
      agentId: "dev-01",
      taskId: "T-1",
      payload: { callId: "c1", tool: "run_tests", argsSummary: "bun test" },
    });
    rt.emit({
      type: "tool.completed",
      agentId: "dev-01",
      taskId: "T-1",
      payload: { callId: "c1", tool: "run_tests", ok: true, summary: "ok", durationMs: 42 },
    });
  });
  const r = new HttpRouter();
  costsRoutes(r, { hub, defaults: () => DEFAULTS });
  const call = async (path: string, init?: RequestInit) => (await r.handle(new Request(`http://x${path}`, init)))!;
  const c = (
    (await (await call(`/projects/${rt.id}/costs?by=provider&task=T-1`)).json()) as { data: Record<string, unknown> }
  ).data;
  expect((c.rows as { key: string }[]).map((x) => x.key)).toEqual(["google", "ollama"]);
  expect((c.total as { costUsd: number }).costUsd).toBeCloseTo(0.75);
  expect((c.traceText as string[]).join("\n")).toContain("tool run_tests 42ms");
  const csv = await call(`/projects/${rt.id}/costs.csv?by=agent`);
  expect(csv.headers.get("content-type")).toContain("text/csv");
  expect(await csv.text()).toStartWith("agent,calls,input_tokens");

  expect(effectiveBudgets(rt, DEFAULTS).project_usd).toBe(40);
  writeProjectInput(rt, "wizard", { budgetUsd: 15 });
  expect(effectiveBudgets(rt, DEFAULTS).project_usd).toBe(15);
  const set = await call(`/projects/${rt.id}/budget`, {
    method: "POST",
    body: JSON.stringify({ project_usd: 25, per_sprint_usd: 5 }),
  });
  expect(((await set.json()) as { data: { project_usd: number; per_sprint_usd: number } }).data).toMatchObject({
    project_usd: 25,
    per_sprint_usd: 5,
  });
  const bad = await call(`/projects/${rt.id}/budget`, { method: "POST", body: JSON.stringify({ project_usd: -1 }) });
  expect(bad.status).toBe(400);
});
