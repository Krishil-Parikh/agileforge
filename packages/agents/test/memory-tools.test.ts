// Agent memory/graph tools and private-memory isolation (plan P7-16, P7-17).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureVault,
  indexVault,
  MemoryRouter,
  MemoryStore,
  Promoter,
  type Proposal,
  privateMemoryRules,
  serializeNote,
} from "@agileforge/memory";
import { evaluate, mergeRulesets, toRuleset } from "@agileforge/policy";
import { agentPolicy, NoneSandbox } from "@agileforge/sandbox";
import { invoke, type ToolContext } from "@agileforge/tools";
import { type MemoryAccess, MemoryReader, memoryPackProvider, memoryTools } from "../src/index.ts";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "af-agent-mem-"));
  const repo = join(root, "repo");
  const vault = join(repo, ".team-memory");
  ensureVault(vault, { constraints: ["Never touch billing/"] });
  writeFileSync(
    join(vault, "contracts", "contract-orders.md"),
    serializeNote(
      { id: "contract-orders", type: "contract", provenance: "debate_judge" },
      "# Orders contract\n\n`POST /orders` → 201 with `{id}`; ORD_409 on duplicate sku.",
    ),
  );
  mkdirSync(join(vault, "graph"), { recursive: true });
  writeFileSync(
    join(vault, "graph", "graph.json"),
    JSON.stringify({
      producer: "tree-sitter",
      nodes: [
        { id: "a", label: "createOrder", kind: "function", file: "src/orders.ts", line: 3 },
        { id: "b", label: "chargeCard", kind: "function", file: "billing/charge.ts", line: 1 },
      ],
      links: [{ source: "a", target: "b", relation: "calls" }],
    }),
  );
  const memoryDb = join(root, "project_memory.sqlite");
  const store = new MemoryStore(memoryDb);
  indexVault(store, vault);
  const agents = join(root, "agents");
  const dev1 = join(agents, "dev-01", "private");
  const dev2 = join(agents, "dev-02", "private");
  mkdirSync(dev1, { recursive: true });
  mkdirSync(dev2, { recursive: true });
  writeFileSync(join(dev2, "secret.md"), "dev-02 private hypothesis");
  const proposals: Proposal[] = [];
  const promoter = new Promoter(vault, store);
  const access: MemoryAccess = {
    router: new MemoryRouter({ workspace: repo, projectMemory: vault, privateDir: dev1 }, "dev-01", [
      "dev-01",
      "dev-02",
    ]),
    vaultDir: vault,
    memoryDb,
    graphFile: join(vault, "graph", "graph.json"),
    async propose(p) {
      proposals.push(p);
      return promoter.propose(p);
    },
  };
  const reader = new MemoryReader(access);
  const tools = Object.fromEntries(memoryTools(reader).map((t) => [t.name, t]));
  const ctx = {
    root: repo,
    agentId: "dev-01",
    taskId: "T-007",
    sandbox: new NoneSandbox(agentPolicy({ worktree: repo, privateDir: dev1, otherPrivateDirs: [dev2] })),
    checkWrite: (abs: string) => (abs.replace(/\\/g, "/").includes("/billing/") ? "outside allowed paths" : undefined),
  } as unknown as ToolContext;
  return { root, repo, vault, dev1, dev2, tools, ctx, reader, proposals, store };
}

test("memory_search, memory_read, graph tools (with lease hint) and memory_note", async () => {
  const s = setup();
  const r = await invoke(s.tools.memory_search!, { query: "ORD_409 duplicate" }, s.ctx);
  expect(r.content).toContain("contracts/contract-orders.md");
  expect(r.content).toContain("(keyword)");
  expect((await invoke(s.tools.memory_read!, { path: "/project-memory/constraints.md" }, s.ctx)).content).toContain(
    "billing",
  );
  const nb = await invoke(s.tools.graph_neighbors!, { symbol: "createOrder" }, s.ctx);
  expect(nb.content).toContain("→ calls chargeCard");
  expect(nb.content).toContain("[outside your allowed paths]");
  expect((await invoke(s.tools.graph_path!, { from: "createOrder", to: "chargeCard" }, s.ctx)).content).toContain(
    "-calls- chargeCard",
  );
  await invoke(s.tools.memory_note!, { path: "t007.md", text: "T-007: suspect off-by-one in qty" }, s.ctx);
  expect((await invoke(s.tools.memory_read!, { path: "/private/t007.md" }, s.ctx)).content).toContain("off-by-one");
});

test("memory_propose: test evidence auto-accepts; no evidence goes to review", async () => {
  const s = setup();
  const ok = await invoke(
    s.tools.memory_propose!,
    {
      path: "decisions/dec-0100-qty.md",
      title: "Quantity must be positive",
      body: "Orders reject qty <= 0 with ORD_422.",
      evidence: ["test orders.qty-positive"],
      evidenceKind: "test",
    },
    s.ctx,
  );
  expect(ok.content).toContain("accepted");
  expect(s.proposals[0]).toMatchObject({ provenance: "qa_verified", author: "dev-01", task: "T-007" });
  const rv = await invoke(
    s.tools.memory_propose!,
    { path: "decisions/dec-0101.md", title: "Use Redis for sessions", body: "Sessions should live in Redis." },
    s.ctx,
  );
  expect(rv.content).toContain("Scrum Master");
});

test("private memory isolation: router, policy and sandbox all refuse another agent's private folder", async () => {
  const s = setup();
  // 1. Router (memory tools).
  await expect(invoke(s.tools.memory_read!, { path: "/private/dev-02/secret.md" }, s.ctx)).rejects.toThrow(
    "owner-only",
  );
  // 2. Policy: the worker merges privateMemoryRules ahead of the profile; even an allow-everything profile is denied.
  const rules = mergeRulesets(
    privateMemoryRules([{ agentId: "dev-02", privateDir: s.dev2 }]),
    toRuleset({ read: "allow", memory_read: "allow", edit: "allow" }),
  );
  expect(evaluate("memory_read", "/private/dev-02/secret.md", rules).effect).toBe("deny");
  expect(evaluate("read", join(s.dev2, "secret.md"), rules).effect).toBe("deny");
  expect(evaluate("read", "/private/notes.md", rules).effect).toBe("allow");
  // 3. Sandbox policy: the other agent's folder is in denyRead, and only the owner's is writable.
  const pol = agentPolicy({ worktree: s.repo, privateDir: s.dev1, otherPrivateDirs: [s.dev2] });
  expect(pol.denyRead).toContain(s.dev2);
  expect(pol.writable).not.toContain(s.dev2);
});

test("memory pack: constraints + contracts + graph neighbourhood + private task notes, within budget", async () => {
  const s = setup();
  writeFileSync(join(s.dev1, "t007.md"), "T-007: the duplicate check lives in createOrder");
  const pack = memoryPackProvider(s.reader, () => ({
    taskId: "T-007",
    taskCard: "Return ORD_409 when sku is duplicated in createOrder",
    targets: ["createOrder"],
  }));
  const text = await pack();
  expect(text).toContain("Never touch billing");
  expect(text).toContain("Contract: contracts/contract-orders.md");
  expect(text).toContain("→ calls chargeCard");
  expect(text).toContain("/private/t007.md");
  expect(Math.ceil(text.length / 4)).toBeLessThan(7600);
});
