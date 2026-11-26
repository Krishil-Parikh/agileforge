// P10-14: the state snapshot carries the latest version of each contract and the live leases.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDeveloper, ProjectHub, projectState } from "../src/index.ts";

test("projectState: latest contract versions + active leases only", () => {
  const rt = new ProjectHub(mkdtempSync(join(tmpdir(), "af-views-"))).create({
    name: "a",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureDeveloper(rt, "dev-be");
  ensureDeveloper(rt, "dev-fe");
  const now = Date.now();
  rt.tx(() => {
    rt.repos.tasks.insert({
      id: "T-1",
      project_id: rt.id,
      sprint_id: null,
      title: "api",
      spec_yaml: "contracts: [orders-api]",
      lane: "backend",
      stage: "working",
      assigned_agent_id: "dev-be",
      branch: null,
      merge_sha: null,
      attempts: 1,
      created_at: now,
      updated_at: now,
    });
    const c = (id: string, v: number, status: string) =>
      rt.store.run(
        `INSERT INTO contracts (id, project_id, name, kind, version, owner_agent_id, consumer_agent_ids_json, spec, status, updated_at)
         VALUES ($id, $p, 'orders-api', 'api_contract', $v, 'dev-be', '["dev-fe"]', 'openapi: 3', $s, $n)`,
        { id, p: rt.id, v, s: status, n: now },
      );
    c("c1", 1, "broken");
    c("c2", 2, "agreed");
    const l = (id: string, pattern: string, exp: number, released: number | null) =>
      rt.store.run(
        `INSERT INTO leases (id, task_id, agent_id, pattern, mode, acquired_at, expires_at, released_at)
         VALUES ($id, 'T-1', 'dev-be', $pat, 'exclusive_write', $n, $e, $r)`,
        { id, pat: pattern, n: now, e: exp, r: released },
      );
    l("l1", "src/api/**", now + 60_000, null);
    l("l2", "src/old/**", now - 1, null); // expired
    l("l3", "src/done/**", now + 60_000, now); // released
  });
  const s = projectState(rt);
  expect(s.contracts).toEqual([
    {
      id: "c2",
      name: "orders-api",
      kind: "api_contract",
      version: 2,
      status: "agreed",
      ownerAgentId: "dev-be",
      consumerAgentIds: ["dev-fe"],
    },
  ]);
  expect(s.leases?.map((x) => x.pattern)).toEqual(["src/api/**"]);
});
