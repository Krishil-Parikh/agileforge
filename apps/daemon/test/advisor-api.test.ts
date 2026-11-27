// P11-05/06: the daemon admits advisor calls within the sprint budget and refuses repeats of answered evidence.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDeveloper, ProjectHub } from "@agileforge/orchestrator";
import { advisorRoutes } from "../src/advisor-api.ts";
import { HttpRouter } from "../src/http.ts";

test("admit: budget per sprint + no repeat of answered evidence; record writes advisor_calls", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-advapi-")));
  const rt = hub.create({
    name: "a",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureDeveloper(rt, "dev-01");
  const r = new HttpRouter();
  advisorRoutes(r, {
    hub,
    who: (req) =>
      req.headers.get("authorization") === "Bearer t" ? { projectId: rt.id, agentId: "dev-01" } : undefined,
    budgets: () => ({ advisor_calls_per_sprint: 2, per_sprint_usd: 10 }),
  });
  const call = async (body: unknown) => {
    const res = await r.handle(
      new Request(`http://x/internal/projects/${rt.id}/advisor`, {
        method: "POST",
        headers: { authorization: "Bearer t" },
        body: JSON.stringify(body),
      }),
    );
    return ((await res!.json()) as { data: Record<string, unknown> }).data;
  };
  expect(await call({ action: "admit", topic: "debugging", fingerprint: "f1" })).toEqual({ ok: true });
  const rec = await call({
    action: "record",
    topic: "debugging",
    fingerprint: "f1",
    advice: { diagnosis: "d" },
    model: "fake/m",
    costUsd: 0.5,
  });
  expect(String(rec.id)).toStartWith("adv");
  expect((await call({ action: "admit", topic: "debugging", fingerprint: "f1" })).reason).toContain(
    "already answered for this evidence",
  );
  await call({ action: "record", topic: "debugging", fingerprint: "f2", model: "fake/m" });
  expect((await call({ action: "admit", topic: "debugging", fingerprint: "f3" })).reason).toContain(
    "advisor budget spent: 2/2",
  );
  const rows = rt.store.all<{ requester_agent_id: string; evidence_ref: string }>(
    "SELECT requester_agent_id, evidence_ref FROM advisor_calls",
  );
  expect(rows.map((x) => x.evidence_ref).sort()).toEqual(["f1", "f2"]);
});
