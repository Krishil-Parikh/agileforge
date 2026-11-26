// Contract tools (P10-06): propose/accept/check round-trip against an injected ledger bridge.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ContractAccess,
  contractAcceptTool,
  contractCheckTool,
  contractProposeTool,
  invoke,
  type ToolContext,
} from "../src/index.ts";

function ctxWith(contracts: ContractAccess): ToolContext {
  return {
    root: mkdtempSync(join(tmpdir(), "af-ct-")),
    sandbox: null as never,
    agentId: "dev-be",
    taskId: "T-1",
    spillDir: "/tmp",
    contracts,
  };
}

test("propose → accept → check pass flow", async () => {
  const ledger: ContractAccess = {
    async propose(o) {
      return { id: "ctr-1", version: 1, status: "proposed", name: o.name };
    },
    async latest() {
      return { id: "ctr-1", version: 1, status: "proposed", spec: "x", kind: "api_contract" };
    },
    async accept() {
      return { status: "agreed" };
    },
    async reject() {
      return { status: "proposed", escalated: false };
    },
    async check() {
      return { ok: true, detail: "structural: 2 paths" };
    },
  };
  const ctx = ctxWith(ledger as never);
  const p = await invoke(
    contractProposeTool,
    {
      name: "orders-api-v1",
      kind: "api_contract",
      spec: "openapi: 3.0.0\npaths:\n  /o:\n    get: {}",
      consumers: ["dev-fe"],
    },
    ctx,
  );
  expect(p.content).toContain("proposed orders-api-v1 v1");
  const a = await invoke(contractAcceptTool, { name: "orders-api-v1" }, ctx);
  expect(a.content).toContain("status: agreed");
  const c = await invoke(contractCheckTool, { name: "orders-api-v1" }, ctx);
  expect(c.content).toContain("CHECKS");
});

test("check failure without note instructs; with note rejects (and surfaces escalation)", async () => {
  let rejected = "";
  const ledger: ContractAccess = {
    async propose() {
      return { id: "ctr-9", version: 2, status: "proposed", name: "n" };
    },
    async latest() {
      return { id: "ctr-9", version: 2, status: "proposed", spec: "x", kind: "type_def" };
    },
    async accept() {
      return { status: "agreed" };
    },
    async reject(_id, note) {
      rejected = note;
      return { status: "proposed", escalated: note.includes("final") };
    },
    async check() {
      return { ok: false, detail: "consumer does not compile" };
    },
  };
  const ctx = ctxWith(ledger as never);
  const c1 = await invoke(contractCheckTool, { name: "orders-api" }, ctx);
  expect([c1.isError, c1.content.includes("reject_note")]).toEqual([true, true]);
  const c2 = await invoke(contractCheckTool, { name: "orders-api", reject_note: "round 4 final" }, ctx);
  expect(c2.content).toContain("ARCHITECT decided");
});

test("unwired runtime answers honestly", async () => {
  const ctx = { root: "/x", sandbox: null, agentId: "a", spillDir: "/tmp" } as unknown as ToolContext;
  const r = await invoke(
    contractProposeTool,
    { name: "nnn", kind: "api_contract", spec: "spec text long enough", consumers: [] },
    ctx,
  );
  expect([r.isError, r.content]).toEqual([true, "contracts are not wired in this runtime"]);
});

test("integration_continue speaks only through ctx.integration (P10-13)", async () => {
  const { integrationContinueTool, invoke } = await import("../src/index.ts");
  const base = { root: "/x", agentId: "dev-01", spillDir: "/x/.s" } as never as Parameters<typeof invoke>[2];
  expect((await invoke(integrationContinueTool, {}, base)).isError).toBe(true);
  const states = [
    { status: "unresolved", report: "routes.ts:2-6" },
    { status: "rebased", report: "" },
  ] as const;
  let i = 0;
  const ctx = { ...base, integration: { continue: async () => states[i++]! } } as typeof base;
  const a = await invoke(integrationContinueTool, {}, ctx);
  expect([a.isError, a.content]).toEqual([true, "conflict markers remain; resolve them first:\nroutes.ts:2-6"]);
  expect((await invoke(integrationContinueTool, {}, ctx)).content).toContain("rebase finished");
});
