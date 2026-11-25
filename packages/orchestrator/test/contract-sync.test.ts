// Contract sync (P10-06): propose artifacts, accept, 3-round cap with architect escalation.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LLMClient } from "@agileforge/llm";
import {
  acceptContract,
  ensureRepo,
  NEGOTIATION_ROUNDS,
  ProjectHub,
  proposeContract,
  rejectContract,
} from "../src/index.ts";

function setup() {
  const home = mkdtempSync(join(tmpdir(), "af-cs-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "cs",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureRepo(rt);
  rt.tx(() => {
    for (const id of ["dev-be", "dev-fe", "arch-01"]) {
      if (rt.repos.agents.get(id)) continue;
      rt.repos.agents.insert({
        id,
        project_id: rt.id,
        role: id === "arch-01" ? "architect" : "developer",
        display_name: id,
        lane: "backend",
        skills_json: "[]",
        model_profile: "dev",
        mode: "development",
        status: "idle",
        a2a_endpoint: null,
        worktree_path: null,
        session_file: "/x",
        session_leaf_id: null,
        tokens_in: 0,
        tokens_cached: 0,
        tokens_out: 0,
        cost_usd: 0,
      });
    }
  });
  const llm = {
    async structured() {
      return {
        value: {
          spec: "openapi: 3.0.0\npaths:\n  /orders:\n    get: {}\n    post: {}",
          rationale: "both sides served",
        },
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, costUsd: 0 },
        model: { provider: "fake", model: "stub" },
      };
    },
  } as unknown as LLMClient;
  return { rt, deps: { llm } };
}

const spec = {
  name: "orders-api-v1",
  kind: "api_contract" as const,
  ownerAgentId: "dev-be",
  consumerAgentIds: ["dev-fe"],
  spec: "openapi: 3.0.0\npaths:\n  /orders:\n    get: {}",
};

test("propose writes the ledger row + vault artifact + consumer notices; accept flips agreed", () => {
  const { rt, deps } = setup();
  const c = proposeContract(rt, deps, spec);
  expect(c.status).toBe("proposed");
  const art = join(rt.project.repo_path, ".team-memory", "contracts", "orders-api-v1.md");
  expect(existsSync(art)).toBe(true);
  expect(readFileSync(art, "utf8")).toContain("status: proposed");
  const notices = rt.log
    .after(rt.id, 0)
    .filter((e) => e.type === "agent.message" && (e.payload as { kind?: string }).kind === "contract_propose");
  expect(notices.map((n) => n.agentId)).toEqual(["dev-fe"]);
  const a = acceptContract(rt, c.id, "dev-fe");
  expect(a.status).toBe("agreed");
  expect(readFileSync(art, "utf8")).toContain("dev-fe · accept");
});

test("rejections round 1-3 bounce to the producer; round 4 escalates to the architect (new agreed version)", async () => {
  const { rt, deps } = setup();
  const c = proposeContract(rt, deps, spec);
  for (let round = 1; round <= NEGOTIATION_ROUNDS; round++) {
    const r = await rejectContract(rt, deps, c.id, "dev-fe", `missing ${round}`);
    expect(r.escalated).toBe(false);
    expect(
      rt.log
        .after(rt.id, 0)
        .filter((e) => e.type === "agent.message" && (e.payload as { kind?: string }).kind === "contract_reject"),
    ).toHaveLength(round);
  }
  const esc = await rejectContract(rt, deps, c.id, "dev-fe", "final objection");
  expect(esc.escalated).toBe(true);
  expect(esc.contract.version).toBe(2);
  expect(esc.contract.status).toBe("agreed");
  expect(esc.contract.ownerAgentId).toBe("arch-01");
  const art = readFileSync(join(rt.project.repo_path, ".team-memory", "contracts", "orders-api-v1.md"), "utf8");
  expect(art).toContain("round 3 · dev-fe · reject: missing 3");
});
