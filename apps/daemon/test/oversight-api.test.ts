// P11-11/12 support: verification + RTM read model; advisor calls, usage vs budget and supervisor alerts; consult now.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putDoc } from "@agileforge/docs";
import { git, INTEGRATED } from "@agileforge/gitops";
import { docsFs, ensureDeveloper, ensureRepo, ProjectHub } from "@agileforge/orchestrator";
import { HttpRouter } from "../src/http.ts";
import { oversightRoutes } from "../src/oversight-api.ts";

test("verification, oversight and consult-now routes", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-ovs-")));
  const rt = hub.create({
    name: "o",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureDeveloper(rt, "dev-01");
  const repo = ensureRepo(rt);
  putDoc(docsFs(rt), "PRD.md", "# PRD\n## Requirements\n### REQ-001: Create\nAcceptance criteria:\n- 201\n");
  writeFileSync(join(repo, "a.ts"), "x");
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "-m",
    "feat: a\n\nTask: T-001\nReqs: REQ-001",
  ]);
  git(repo, ["branch", "-f", INTEGRATED, "HEAD"]);
  rt.tx(() => {
    rt.store.run(
      "INSERT INTO advisor_calls (id, project_id, requester_agent_id, task_id, topic, evidence_ref, advice_json, model, cost_usd, created_at) VALUES ('adv-1', $p, 'dev-01', NULL, 'debugging', 'f', '{\"diagnosis\":\"d\"}', 'fake/m', 0.2, $t)",
      { p: rt.id, t: Date.now() },
    );
    rt.emit({
      type: "supervisor.alert",
      agentId: "dev-01",
      payload: { detector: "loop", severity: "warn", message: "looping", action: "debugging" },
    });
  });
  const steered: string[] = [];
  const r = new HttpRouter();
  oversightRoutes(r, {
    hub,
    budgets: () => ({ advisor_calls_per_sprint: 6, per_sprint_usd: 10 }),
    steer: async (_p, a, t) => (steered.push(`${a}: ${t}`), true),
  });
  const get = async (path: string) =>
    ((await (await r.handle(new Request(`http://x${path}`)))!.json()) as { data: Record<string, unknown> }).data;
  const v = await get(`/projects/${rt.id}/verification`);
  expect((v.rtm as { req: string; status: string }[])[0]).toMatchObject({ req: "REQ-001", status: "untested" });
  const o = await get(`/projects/${rt.id}/oversight`);
  expect((o.calls as { id: string; advice: unknown }[])[0]).toMatchObject({ id: "adv-1", advice: { diagnosis: "d" } });
  expect(o.usage).toMatchObject({ calls: 1, usd: 0.2 });
  expect((o.alerts as { detector: string; action: string }[])[0]).toMatchObject({
    detector: "loop",
    action: "debugging",
  });
  const res = await r.handle(
    new Request(`http://x/projects/${rt.id}/agents/dev-01/consult`, {
      method: "POST",
      body: JSON.stringify({ topic: "security", question: "is auth ok?" }),
    }),
  );
  expect(((await res!.json()) as { data: { requested: boolean } }).data.requested).toBe(true);
  expect(steered[0]).toContain("ask_advisor (topic security)");
}, 60_000);
