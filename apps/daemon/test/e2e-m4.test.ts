// M4 exit criterion (TA §28): point AgileForge at a real repo — the graph is built, a memory pack is retrieved per
// task within budgets, private memory is isolated. This drives the daemon API end to end (fake LLM, no network,
// AgileForge's own Graphify port builds the graph; the semantic doc pass is skipped).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient, type ProjectState, type ProjectSummary } from "@agileforge/events";
import {
  createKeyStore,
  createLLM,
  FakeProvider,
  loadLLMConfig,
  ModelCatalog,
  ProviderRegistry,
} from "@agileforge/llm";
import { startDaemon } from "../src/index.ts";

const home = mkdtempSync(join(tmpdir(), "af-m4-"));
const d = await startDaemon({
  home,
  register: false,
  sandbox: "none",
  preflightAuto: "skip",
  codeOnlyGraph: true,
  llm: () =>
    createLLM({
      config: loadLLMConfig({ home: "/nonexistent" }),
      registry: new ProviderRegistry().register(new FakeProvider({ turns: [], onExhausted: "say_ok" })),
      catalog: new ModelCatalog(),
      keys: createKeyStore({ env: {}, path: "/nonexistent" }),
    }),
});
afterAll(() => d.stop());
const api = new DaemonClient({ url: d.info.url, token: d.info.token });

function sourceRepo() {
  const src = mkdtempSync(join(tmpdir(), "af-m4-src-"));
  mkdirSync(join(src, "src"));
  writeFileSync(join(src, "package.json"), JSON.stringify({ dependencies: { express: "4", pg: "8" } }));
  writeFileSync(
    join(src, "src", "orders.ts"),
    "import { insertOrder } from './db';\nexport function createOrder(sku: string) { return insertOrder(sku); }\n",
  );
  writeFileSync(join(src, "src", "db.ts"), "export function insertOrder(sku: string) { return { sku }; }\n");
  writeFileSync(join(src, "orders.csv"), "id,sku,qty\n1,A,2\n2,B,3\n");
  const docs = mkdtempSync(join(tmpdir(), "af-m4-docs-"));
  writeFileSync(join(docs, "brief.md"), "# Brief\n\nDuplicate SKUs must return error ORD_409.\n");
  return { src, brief: join(docs, "brief.md") };
}

test("M4: start → preflight → ingestion; graph, memory search, tree, lint, proposals, datasets via the API", async () => {
  const { src, brief } = sourceRepo();
  const p = await api.post<ProjectSummary>("/projects", {
    name: "m4",
    problemStatement: "Shop staff create orders",
    source: { type: "local_dir", path: src },
    documents: [brief],
    constraints: "- never touch billing",
  });
  const started = await api.post<{ phase: string }>(`/projects/${p.id}/start`, { wait: true });
  // Since P8-18 the driver continues into the kickoff runner, which needs a real model (the cluster answer is
  // structured JSON); with this ingestion-only script it parks at "kickoff".
  expect(started.phase).toBe("kickoff");
  const st = await api.get<ProjectState>(`/projects/${p.id}/state`);
  expect(st.checkpoints.map((c) => c.kind)).toEqual(expect.arrayContaining(["project_start", "post_ingestion"]));

  const ing = await api.get<{ report: { stack: { tags: string[] }; datasets: Array<{ name: string }> } }>(
    `/projects/${p.id}/ingest`,
  );
  expect(ing.report.stack.tags).toEqual(expect.arrayContaining(["express", "postgres"]));
  expect(ing.report.datasets.map((x) => x.name)).toEqual(["orders"]);

  const sum = await api.get<{ available: boolean; producer: string; nodes: number }>(`/projects/${p.id}/graph/summary`);
  expect(sum).toMatchObject({ available: true, producer: "agileforge-graphify" });
  const nb = await api.get<{ neighbours: Array<{ node: { label: string }; via: string }> }>(
    `/projects/${p.id}/graph?id=createOrder`,
  );
  expect(nb.neighbours.some((n) => n.via === "calls" && n.node.label === "insertOrder()")).toBe(true);
  const path = await api.get<{ path: unknown[] | null }>(`/projects/${p.id}/graph?from=orders.ts&to=insertOrder`);
  expect(path.path?.length).toBeGreaterThan(1);

  const s = await api.get<{ mode: string; hits: Array<{ path: string }> }>(`/projects/${p.id}/memory/search?q=ORD_409`);
  expect(s.mode).toBe("keyword");
  expect(s.hits[0]?.path).toBe("sources/brief.md");
  const tree = await api.get<{ notes: Array<{ path: string }> }>(`/projects/${p.id}/memory/tree`);
  expect(tree.notes.map((n) => n.path)).toEqual(
    expect.arrayContaining(["constraints.md", "hot.md", "index.md", "datasets/orders.md", "graph/GRAPH_REPORT.md"]),
  );
  const note = await api.get<{ body: string }>(`/projects/${p.id}/memory/note?path=constraints.md`);
  expect(note.body).toContain("never touch billing");
  expect(await api.get<unknown[]>(`/projects/${p.id}/memory/lint`)).toBeArray();

  // Worker-side routes (a registered worker token).
  d.ctx.workerTokens.set("tok-dev1", { projectId: p.id, agentId: "dev-01" });
  const worker = new DaemonClient({ url: d.info.url, token: "tok-dev1" });
  const q = await worker.post<{ rows: Array<Record<string, unknown>> }>(`/internal/projects/${p.id}/datasets/query`, {
    dataset: "orders",
    sql: "SELECT COUNT(*) AS n FROM data",
  });
  expect(Number(q.rows[0]?.n)).toBe(2);
  const ok = await worker.post<{ status: string }>(`/internal/projects/${p.id}/memory/propose`, {
    path: "decisions/dec-0001-sku.md",
    type: "decision",
    title: "SKU uniqueness",
    body: "createOrder rejects duplicate SKUs with ORD_409.",
    provenance: "qa_verified",
    evidence: ["test orders.duplicate-sku"],
  });
  expect(ok.status).toBe("accepted");
  // A worker cannot claim SME provenance; without evidence it goes to review (an approval for now).
  const rv = await worker.post<{ status: string; approvalId?: string }>(`/internal/projects/${p.id}/memory/propose`, {
    path: "decisions/dec-0002-cache.md",
    type: "decision",
    title: "Cache products",
    body: "Products are cached in Redis for ten minutes.",
    provenance: "sme_input",
  });
  expect(rv.status).toBe("needs_review");
  expect((await api.get<unknown[]>(`/projects/${p.id}/memory/proposals`)).length).toBe(1);
  // The other project's token can't use these routes.
  d.ctx.workerTokens.set("tok-other", { projectId: "prj_other", agentId: "dev-01" });
  const other = new DaemonClient({ url: d.info.url, token: "tok-other" });
  await expect(
    other.post(`/internal/projects/${p.id}/datasets/query`, { dataset: "orders", sql: "SELECT 1" }),
  ).rejects.toThrow();
}, 180_000);
