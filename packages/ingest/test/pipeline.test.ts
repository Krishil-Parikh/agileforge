import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normaliseRepo } from "@agileforge/gitops";
import { CodeGraph, MemoryStore, retrieve } from "@agileforge/memory";
import { datasetQuery, detectStack, graphPath, refreshAfterMerge, runIngestion } from "../src/index.ts";

function fixture() {
  const src = mkdtempSync(join(tmpdir(), "af-ing-src-"));
  mkdirSync(join(src, "src"));
  mkdirSync(join(src, "data"));
  writeFileSync(
    join(src, "package.json"),
    JSON.stringify({ dependencies: { next: "15", pg: "8" }, devDependencies: { vitest: "3" } }),
  );
  writeFileSync(
    join(src, "src", "orders.ts"),
    "import { save } from './db';\nexport function createOrder(sku: string) { return save(sku); }\n",
  );
  writeFileSync(join(src, "src", "db.ts"), "export function save(x: string) { return x; }\n");
  writeFileSync(join(src, "data", "orders.csv"), "id,sku,qty\n1,A,2\n2,B,\n3,A,5\n");
  writeFileSync(join(src, "Dockerfile"), "FROM node:22\n");
  const docs = mkdtempSync(join(tmpdir(), "af-ing-docs-"));
  writeFileSync(join(docs, "schema.sql"), "CREATE TABLE orders (id INT PRIMARY KEY, sku TEXT NOT NULL, qty INT);\n");
  writeFileSync(
    join(docs, "api.yaml"),
    "openapi: 3.0.0\ninfo: {title: Orders, version: '1'}\npaths:\n  /orders:\n    post: {operationId: createOrder, summary: Create an order}\n",
  );
  const repo = join(mkdtempSync(join(tmpdir(), "af-ing-repo-")), "repo");
  normaliseRepo({ type: "local_dir", path: src, mode: "isolated" }, repo);
  return { repo, docs: [join(docs, "schema.sql"), join(docs, "api.yaml")] };
}

test("full ingestion: stack, graph (built-in Graphify), dataset profile, docs, index, retrieval", async () => {
  const { repo, docs } = fixture();
  const memoryDb = join(repo, "..", "project_memory.sqlite");
  const stages: string[] = [];
  const r = await runIngestion({
    repo,
    memoryDb,
    problemStatement: "Let shop staff create orders",
    constraints: ["Do not touch billing"],
    documents: docs,
    onProgress: (s, pct) => pct === 100 && stages.push(s),
  });
  expect(r.errors).toEqual([]);
  expect(r.stack.tags).toEqual(expect.arrayContaining(["nextjs", "postgres", "vitest", "docker", "typescript"]));
  expect(r.graph.producer).toBe("agileforge-graphify");
  expect(r.graph.communities).toBeGreaterThan(0);
  expect(readFileSync(join(repo, ".team-memory", "graph", "GRAPH_REPORT.md"), "utf8")).toContain("## God Nodes");
  expect(r.degraded).toEqual(["no_embeddings"]);
  expect(r.datasets[0]).toMatchObject({ name: "orders", rows: 3, columns: 3 });
  expect(readFileSync(join(repo, ".team-memory", "datasets", "orders.md"), "utf8")).toContain("| qty |");
  expect(r.documents.map((d) => d.kind).sort()).toEqual(["openapi", "sql"]);
  expect(new Set(stages)).toEqual(
    new Set(["vault", "stack", "graph", "datasets", "documents", "index", "embed", "lint"]),
  );
  expect(r.lint.filter((i) => i.rule === "dead_link")).toEqual([]);

  const graph = CodeGraph.load(graphPath(repo))!;
  const store = new MemoryStore(memoryDb);
  const hits = await retrieve(store, "how do we create an order", { graph });
  expect(hits.hits.map((h) => h.chunk.path)).toContain("sources/src-api.md");
  store.close();

  const rows = await datasetQuery(
    join(repo, "data", "orders.csv"),
    "SELECT sku, SUM(qty) AS n FROM data GROUP BY sku ORDER BY sku",
  );
  expect(rows.rows).toEqual(
    [
      { sku: "A", n: "7" },
      { sku: "B", n: null },
    ].map((x) => ({ ...x, n: x.n === null ? null : expect.anything() })),
  );
  await expect(datasetQuery(join(repo, "data", "orders.csv"), "DROP TABLE data")).rejects.toThrow("read-only");

  // Incremental refresh after a "merge" touching one file.
  writeFileSync(
    join(repo, "src", "db.ts"),
    "export function save(x: string) { return x; }\nexport function remove(x: string) { return x; }\n",
  );
  const inc = await refreshAfterMerge({ repo, memoryDb, changedFiles: ["src/db.ts"] });
  expect(inc.incremental).toBe(true);
  expect(CodeGraph.load(graphPath(repo))!.find("remove")[0]?.file).toBe("src/db.ts");
  expect(CodeGraph.load(graphPath(repo))!.find("createOrder")).toHaveLength(1);
}, 120_000);

test("stack detection on python manifests", () => {
  const d = mkdtempSync(join(tmpdir(), "af-py-"));
  writeFileSync(join(d, "requirements.txt"), "fastapi==0.110\npandas\npytest\n");
  const s = detectStack(d, ["requirements.txt", "app/main.py", "app/x.py"]);
  expect(s.tags).toEqual(expect.arrayContaining(["fastapi", "pandas", "pytest", "python"]));
  expect(s.lanes.backend).toContain("fastapi");
});
