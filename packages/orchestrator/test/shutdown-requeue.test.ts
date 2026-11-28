// Live-run fix: a daemon restart stopped the QA agent mid-task; the task was marked "blocked: agent stopped" and its
// lease then blocked the next task. A task interrupted by shutdown is requeued with its leases released.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveAgent } from "@agileforge/a2a";
import { LeaseManager } from "@agileforge/scheduler";
import { ensureDeveloper, ensureRepo, ProjectHub, runSingleTask } from "../src/index.ts";

const card = {
  id: "T-1",
  title: "acceptance",
  req_ids: [],
  lane: "qa" as const,
  depends_on: [],
  contracts: [],
  allowed_paths: ["qa/acceptance/**"],
  acceptance: [],
  estimate: "S" as const,
};

for (const shuttingDown of [true, false])
  test(`agent stopped while ${shuttingDown ? "the daemon shuts down → requeued, lease freed" : "running → blocked"}`, async () => {
    const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-shut-")));
    const rt = hub.create({
      name: "s",
      problemStatement: "x",
      sourceType: "greenfield",
      sourceUri: null,
      workspaceMode: "isolated",
    });
    ensureRepo(rt);
    ensureDeveloper(rt, "qa-01");
    ensureDeveloper(rt, "qa-02");
    for (const id of [card.id, "T-2"])
      rt.repos.tasks.insert({
        id,
        project_id: rt.id,
        sprint_id: null,
        title: card.title,
        spec_yaml: "",
        lane: "qa",
        stage: "working_queued",
        attempts: 0,
        created_at: Date.now(),
        updated_at: Date.now(),
      } as never);
    const worker = serveAgent({
      agentId: "qa-01",
      role: "qa",
      description: "stops",
      handle: async () => {
        rt.shuttingDown = shuttingDown;
        return { state: "failed", text: "" };
      },
    });
    try {
      const host = { ensureWorker: async () => ({ url: worker.url, token: "" }) };
      const r = await runSingleTask(rt, card, host, { agentId: "qa-01" });
      expect(r.stage).toBe(shuttingDown ? "working_queued" : "blocked");
      expect(rt.repos.tasks.require(card.id).stage).toBe(r.stage);
      const other = new LeaseManager(rt.store).acquire("T-2", "qa-02", ["qa/acceptance/**"]);
      expect(other.denied.length).toBe(shuttingDown ? 0 : 1);
    } finally {
      worker.stop();
    }
  }, 60_000);
