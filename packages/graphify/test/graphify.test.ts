// Behaviour checks for the Graphify port, modelled on upstream tests (test_ids, test_cluster, test_analyze,
// test_extract, test_serve, test_report).
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  build,
  cluster,
  cohesionScore,
  extractFile,
  extractMarkdown,
  findImportCycles,
  Graph,
  GraphServer,
  godNodes,
  graphify,
  loadGraph,
  louvain,
  makeId,
  queryGraph,
  shortestPath,
  surprisingConnections,
} from "../src/index.ts";

describe("ids", () => {
  test("make_id keeps every path segment and normalises", () => {
    expect(makeId("docs/v1/api/README")).toBe("docs_v1_api_readme");
    expect(makeId("src/orders", "createOrder")).toBe("src_orders_createorder");
    expect(makeId("_a.", ".b_")).toBe("a_b");
  });
});

describe("cluster", () => {
  test("louvain separates two cliques joined by one bridge", () => {
    const w = new Map<string, Map<string, number>>();
    const link = (a: string, b: string) => {
      for (const [x, y] of [
        [a, b],
        [b, a],
      ] as const) {
        if (!w.has(x)) w.set(x, new Map());
        w.get(x)!.set(y, 1);
      }
    };
    for (const g of [
      ["a", "b", "c", "d"],
      ["e", "f", "g", "h"],
    ])
      for (const x of g) for (const y of g) if (x < y) link(x, y);
    link("d", "e");
    const parts = louvain(w).map((p) => p.join(""));
    expect(parts.sort()).toEqual(["abcd", "efgh"]);
  });

  test("cohesion ignores self-loops; isolates become singleton communities; ids ordered by size", () => {
    const G = new Graph();
    for (const id of ["a", "b", "c", "z"]) G.addNode({ id, label: id, file_type: "code", source_file: "x.ts" });
    G.addEdge({ source: "a", target: "b", relation: "calls", confidence: "EXTRACTED" });
    G.addEdge({ source: "b", target: "c", relation: "calls", confidence: "EXTRACTED" });
    G.addEdge({ source: "a", target: "a", relation: "calls", confidence: "EXTRACTED" });
    expect(cohesionScore(G, ["a", "b"])).toBe(1);
    const c = cluster(G);
    expect(c.get(0)!.length).toBeGreaterThanOrEqual(c.get(c.size - 1)!.length);
    expect([...c.values()].some((ns) => ns.length === 1 && ns[0] === "z")).toBe(true);
  });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "af-gfy-"));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "docs"));
  writeFileSync(
    join(root, "src", "db.ts"),
    [
      "/** Connection pool shared by every repository; sized for the worker count. */",
      "export class Pool {",
      "  query(sql: string) { return this.run(sql); }",
      "  run(sql: string) { return sql; }",
      "}",
      "export function saveOrder(o: unknown) { return new Pool().query(String(o)); }",
      "// NOTE: orders are written synchronously so the receipt id is known immediately.",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(root, "src", "orders.ts"),
    "import { saveOrder } from './db';\nimport type { Pool } from './db';\nexport function createOrder(sku: string) { return saveOrder({ sku }); }\nexport function helper() { return createOrder('a'); }\n",
  );
  writeFileSync(join(root, "src", "a.ts"), "import { b } from './b';\nexport const a = () => b();\n");
  writeFileSync(
    join(root, "src", "b.ts"),
    "import { a } from './a';\nexport function b() { return 1; }\nexport function callA() { return a(); }\n",
  );
  writeFileSync(
    join(root, "app.py"),
    '"""Service entry point for the orders API, wiring routes to handlers."""\nfrom src import x\n\nclass Handler:\n    """Handles HTTP requests for orders and returns JSON bodies."""\n    def get(self):\n        return self.render()\n    def render(self):\n        return 1\n\ndef main():\n    # WHY: a single handler keeps the demo small.\n    return Handler().get()\n',
  );
  writeFileSync(
    join(root, "docs", "design.md"),
    "# Design\n\n## Storage\n\nOrders go through `saveOrder` into the `Pool`. See [api](api.md).\n",
  );
  writeFileSync(join(root, "docs", "api.md"), "# API\n\n`createOrder` is the entry point.\n");
  return root;
}

describe("extract + build", () => {
  test("Graphify node conventions, rationale nodes and confidence rules", async () => {
    const root = fixture();
    const db = (await extractFile(root, "src/db.ts"))!;
    const labels = db.nodes.map((n) => n.label);
    expect(labels).toEqual(expect.arrayContaining(["db.ts", "Pool", ".query()", ".run()", "saveOrder()"]));
    expect(db.nodes.find((n) => n.label === ".query()")!.id).toBe("src_db_pool_query");
    expect(db.edges.some((e) => e.relation === "method" && e.source === "src_db_pool")).toBe(true);
    const rationale = db.nodes.filter((n) => n.file_type === "rationale").map((n) => n.label);
    expect(rationale).toContain("Connection pool shared by every repository; sized for the worker count");
    expect(rationale.some((l) => l.includes("NOTE: orders are written synchronously"))).toBe(true);
    const py = (await extractFile(root, "app.py"))!;
    expect(py.nodes.filter((n) => n.file_type === "rationale").length).toBe(3); // module + class docstrings, WHY comment

    const code = await Promise.all(
      ["src/db.ts", "src/orders.ts", "src/a.ts", "src/b.ts", "app.py"].map((f) => extractFile(root, f)),
    );
    const docs = ["docs/design.md", "docs/api.md"].map((f) => extractMarkdown(root, f));
    const G = build({ code: code.filter((x) => x !== null), docs });
    const edge = (s: string, t: string, rel: string) =>
      [...G.edges()].find((e) => e.source === s && e.target === t && e.relation === rel);
    expect(edge("src_db_pool_query", "src_db_pool_run", "calls")?.confidence).toBe("EXTRACTED"); // this.run()
    expect(edge("src_orders_createorder", "src_db_saveorder", "calls")?.confidence).toBe("INFERRED"); // cross-file unique
    expect(edge("src_orders_helper", "src_orders_createorder", "calls")?.confidence).toBe("EXTRACTED"); // same file
    expect(edge("app_handler_get", "app_handler_render", "calls")?.confidence).toBe("EXTRACTED"); // self.render()
    expect(edge("src_orders", "src_db", "imports_from")).toBeDefined();
    expect([...G.edges()].some((e) => e.relation === "references" && e.target === "docs_api")).toBe(true);
    expect([...G.edges()].some((e) => e.relation === "mentions" && e.target === "src_db_saveorder")).toBe(true);
    // god nodes exclude file hubs and method stubs
    expect(godNodes(G).every((g) => !g.label.endsWith(".ts") && !g.label.startsWith("."))).toBe(true);
    // a.ts ↔ b.ts is a real cycle; orders → db via `import type` is not counted twice
    expect(findImportCycles(G).map((c) => c.cycle)).toEqual([["src/a.ts", "src/b.ts"]]);
  }, 60_000);
});

describe("pipeline, report, query, MCP", () => {
  test("graphify(root) writes graph.json + GRAPH_REPORT.md; cache makes the second run hit", async () => {
    const root = fixture();
    const r1 = await graphify(root, { commit: "abc12345" });
    expect(r1.cache.misses).toBeGreaterThan(0);
    const report = readFileSync(r1.reportPath, "utf8");
    for (const h of [
      "## Corpus Check",
      "## Summary",
      "## God Nodes",
      "## Surprising Connections",
      "## Import Cycles",
      "## Communities",
      "## Graph Freshness",
    ])
      expect(report).toContain(h);
    expect(report).toContain("2-file cycle: `src/a.ts -> src/b.ts -> src/a.ts`");
    const j = JSON.parse(readFileSync(r1.graphPath, "utf8"));
    expect(j.graph.schema_version).toBe(1);
    expect(j.nodes.every((n: { community?: number }) => typeof n.community === "number")).toBe(true);
    const r2 = await graphify(root);
    expect(r2.cache.misses).toBe(0);
    expect(r2.G.nodeCount).toBe(r1.G.nodeCount);

    const { G, communities } = loadGraph(r1.graphPath);
    const text = queryGraph(G, "how does createOrder save orders", { tokenBudget: 2000 });
    expect(text.split("\n")[0]).toMatch(/^NODE createOrder\(\)/);
    expect(text).toContain("--calls [INFERRED]--> saveOrder()");
    expect(text.length).toBeLessThan(2000 * 3 + 200);
    // Seeds survive any budget (Graphify #BUG2).
    expect(queryGraph(G, "createOrder", { tokenBudget: 60 }).split("\n")[0]).toMatch(/^NODE createOrder\(\)/);
    const p = shortestPath(G, "createOrder", "Pool")!;
    expect(p.path.map((s) => s.label)).toEqual(["createOrder()", "saveOrder()", "Pool"]);
    expect(p.confidence).toBe("INFERRED");
    expect(surprisingConnections(G, communities).length).toBeGreaterThan(0);

    const srv = new GraphServer(r1.graphPath);
    const list = srv.handle({ id: 1, method: "tools/list" }) as { result: { tools: Array<{ name: string }> } };
    expect(list.result.tools.map((t) => t.name)).toEqual([
      "query_graph",
      "get_node",
      "get_neighbors",
      "get_community",
      "god_nodes",
      "graph_stats",
      "shortest_path",
    ]);
    const call = srv.handle({
      id: 2,
      method: "tools/call",
      params: { name: "get_neighbors", arguments: { label: "saveOrder" } },
    }) as { result: { content: Array<{ text: string }> } };
    expect(call.result.content[0]!.text).toContain("← calls [INFERRED] createOrder()");
  }, 120_000);

  test("stdio MCP server speaks JSON-RPC", async () => {
    const root = fixture();
    const r = await graphify(root);
    const proc = Bun.spawn(
      [process.execPath, join(import.meta.dir, "..", "src", "cli.ts"), "serve", "--graph", r.graphPath],
      { stdin: "pipe", stdout: "pipe" },
    );
    const send = (m: unknown) => proc.stdin.write(`${JSON.stringify(m)}\n`);
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "graph_stats", arguments: {} } });
    await proc.stdin.flush();
    const reader = proc.stdout.getReader();
    let buf = "";
    while ((buf.match(/\n/g) ?? []).length < 2) buf += new TextDecoder().decode((await reader.read()).value);
    proc.kill();
    const [init, stats] = buf
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(init.result.serverInfo.name).toBe("agileforge-graphify");
    expect(stats.result.content[0].text).toMatch(/^Nodes: \d+/);
  }, 60_000);
});
