// Contract ledger (P10-04, TA §16.4): lifecycle, versioning, agreed-for-parallel semantics.
import { expect, test } from "bun:test";
import { migrate, Store } from "@agileforge/store";
import { ContractError, ContractLedger } from "../src/index.ts";

function ledger(): ContractLedger {
  const store = new Store(":memory:");
  migrate(store);
  store.run(
    "INSERT INTO projects (id, name, problem_statement, source_type, source_uri, repo_path, workspace_mode, phase, paused, timeline_id, created_at, updated_at) VALUES ('p1','d','x','greenfield',NULL,'/x','isolated','sprint_active',0,'t1',0,0)",
  );
  for (const id of ["dev-be", "dev-fe", "qa-1"])
    store.run(
      "INSERT INTO agents (id, project_id, role, display_name, lane, skills_json, model_profile, mode, status, worktree_path, session_file, session_leaf_id, tokens_in, tokens_cached, tokens_out, cost_usd) VALUES (?,'p1','developer',?,'backend','[]','dev','development','idle','/x/w','/x/s',NULL,0,0,0,0)",
      [id, id],
    );
  return new ContractLedger(store);
}

const base = {
  name: "orders-api-v1",
  kind: "api_contract" as const,
  ownerAgentId: "dev-be",
  consumerAgentIds: ["dev-fe"],
  spec: "openapi: {}",
};

test("propose → agree → fulfill → verify walks the ledger", () => {
  const l = ledger();
  const c = l.propose("p1", base);
  expect([c.version, c.status, l.isAgreed("p1", base.name)]).toEqual([1, "proposed", false]);
  l.agree(c.id);
  expect(l.isAgreed("p1", base.name)).toBe(true);
  l.fulfill(c.id);
  expect(l.isAgreed("p1", base.name)).toBe(true); // fulfilled still satisfies parallel pairing
  l.verify(c.id, "abc123");
  expect(l.get(c.id)!.verifiedSha).toBe("abc123");
});

test("illegal moves throw; break allows re-negotiation at version+1", () => {
  const l = ledger();
  const c = l.propose("p1", base);
  expect(() => l.fulfill(c.id)).toThrow(ContractError);
  l.break(c.id); // proposed → broken is legal
  const again = l.propose("p1", base);
  expect([again.version, again.status]).toEqual([2, "proposed"]);
  expect(l.latest("p1", base.name)!.id).toBe(again.id);
  const v2 = l.latest("p1", base.name)!;
  l.agree(v2.id);
  l.break(v2.id);
  expect(() => l.agree(v2.id)).toThrow(/illegal broken → agreed/);
});

test("consumers dedupe and round-trip", () => {
  const l = ledger();
  const c = l.propose("p1", { ...base, consumerAgentIds: ["dev-fe", "dev-fe", "qa-1"] });
  expect(l.consumers(c.id)).toEqual(["dev-fe", "qa-1"]);
});
