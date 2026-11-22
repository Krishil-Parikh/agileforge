import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPack,
  chunkMarkdown,
  type Embedder,
  ensureVault,
  expandQuery,
  indexVault,
  lintVault,
  MemoryRouter,
  MemoryStore,
  Promoter,
  parseNote,
  reembed,
  retrieve,
  serializeNote,
  splitIdentifier,
  splitRoute,
  writeGenerated,
} from "../src/index.ts";

function vault() {
  const dir = mkdtempSync(join(tmpdir(), "af-vault-"));
  ensureVault(dir, { problemStatement: "Build an orders API", constraints: ["Never touch billing/"] });
  writeFileSync(
    join(dir, "decisions", "dec-0001-postgres.md"),
    serializeNote(
      { id: "dec-0001", type: "decision", provenance: "debate_judge" },
      "# Use Postgres\n\nWe store orders in PostgreSQL with the `orders` table. See [[problem-statement]].",
    ),
  );
  writeFileSync(
    join(dir, "contracts", "contract-orders-api.md"),
    serializeNote(
      { id: "contract-orders-api", type: "contract", provenance: "debate_judge" },
      "# Orders API\n\n`POST /orders` creates an order via `createOrder`. Error code ORD_409 on duplicate.",
    ),
  );
  return dir;
}

/** Deterministic bag-of-letters embedder (enough to rank "database" near "postgres storage"). */
function fakeEmbedder(model = "fake-embed"): Embedder {
  const words = ["order", "postgres", "database", "storage", "billing", "error", "api"];
  return {
    async embed(texts) {
      return {
        model,
        vectors: texts.map((t) => {
          const l = t.toLowerCase();
          const v = words.map((w) => (l.includes(w) ? 1 : 0));
          if (l.includes("database")) v[1] = 1; // synonym knowledge a real model has
          return v.map((x) => x + 0.01);
        }),
      };
    },
  };
}

describe("chunker", () => {
  test("splits at headings and keeps chunks under target", () => {
    const md = `# A\n${"word ".repeat(900)}\n## B\nshort\n## C\n${"x ".repeat(50)}`;
    const cs = chunkMarkdown(md, { target: 400 });
    expect(cs.length).toBeGreaterThan(2);
    for (const c of cs) expect(c.tokens).toBeLessThanOrEqual(420);
  });
  test("headings inside code fences are not split points", () => {
    expect(chunkMarkdown("# T\n```\n# not a heading\n```\n").length).toBe(1);
  });
});

describe("frontmatter", () => {
  test("round-trips", () => {
    const n = parseNote(serializeNote({ id: "x", type: "decision", links: ["[[PRD]]"] }, "# X\nbody"));
    expect(n.meta?.id).toBe("x");
    expect(n.meta?.status).toBe("active");
    expect(n.body).toContain("body");
  });
});

describe("vault", () => {
  test("index/hot are generated within caps and the linter finds dead links and missing frontmatter", () => {
    const dir = vault();
    writeFileSync(join(dir, "decisions", "raw.md"), "# Raw\n\nlinks to [[nowhere]]");
    const { index, hot } = writeGenerated(dir);
    expect(index.split("\n").length).toBeLessThanOrEqual(81);
    expect(hot).toContain("Orders API");
    const issues = lintVault(dir);
    expect(issues.some((i) => i.rule === "dead_link" && i.path === "decisions/raw.md")).toBe(true);
    expect(issues.some((i) => i.rule === "missing_frontmatter" && i.path === "decisions/raw.md")).toBe(true);
    expect(issues.some((i) => i.rule === "dead_link" && i.path.startsWith("decisions/dec-0001"))).toBe(false);
  });
});

describe("retrieval", () => {
  test("keyword mode (no_embeddings) finds code identifiers through identifier splitting", async () => {
    const dir = vault();
    const store = new MemoryStore(":memory:");
    indexVault(store, dir);
    const r = await retrieve(store, "where is create order implemented");
    expect(r.mode).toBe("keyword");
    expect(r.hits[0]?.chunk.path).toBe("contracts/contract-orders-api.md");
    expect(splitIdentifier("parseOrderItems")).toEqual(["parseOrderItems", "parse", "order", "items"]);
    expect(expandQuery("orders", { symbolsFor: () => ["createOrder"] })).toContain("create");
  });

  test("exact error codes rank first in both modes", async () => {
    const store = new MemoryStore(":memory:");
    indexVault(store, vault());
    expect((await retrieve(store, "ORD_409")).hits[0]?.chunk.path).toBe("contracts/contract-orders-api.md");
  });

  test("hybrid mode after re-embed; only current-model vectors are used; model switch re-embeds", async () => {
    const store = new MemoryStore(":memory:");
    indexVault(store, vault());
    const e1 = fakeEmbedder("m1");
    // Before the re-embed job runs, search degrades to keyword even with an embedder.
    expect((await retrieve(store, "database", { embedder: e1 })).mode).toBe("keyword");
    const rep = await reembed(store, e1);
    expect(rep.remaining).toBe(0);
    const r = await retrieve(store, "which database", { embedder: e1 });
    expect(r.mode).toBe("hybrid");
    expect(r.hits[0]?.chunk.path).toBe("decisions/dec-0001-postgres.md");
    const e2 = fakeEmbedder("m2");
    expect((await retrieve(store, "database", { embedder: e2 })).mode).toBe("keyword");
    const rep2 = await reembed(store, e2);
    expect(rep2.pruned).toBeGreaterThan(0);
    expect(store.vectorCount("m1")).toBe(0);
  });
});

describe("pack", () => {
  test("enforces per-section budgets", () => {
    const big = "line of text\n".repeat(2000);
    const p = buildPack({ constraints: "- x", hot: big, graph: big, privateNotes: [{ path: "n.md", text: big }] });
    expect(p.sections.always).toBeLessThanOrEqual(1520);
    expect(p.sections.graph).toBeLessThanOrEqual(2020);
    expect(p.sections.private).toBeLessThanOrEqual(1020);
    expect(p.truncated).toEqual(expect.arrayContaining(["always", "graph", "private"]));
  });
});

describe("router", () => {
  const r = new MemoryRouter({ workspace: "/w", projectMemory: "/m", privateDir: "/p/dev-01/private" }, "dev-01", [
    "dev-01",
    "dev-02",
  ]);
  test("CompositeBackend prefix semantics", () => {
    expect(splitRoute("/project-memory/decisions/x.md")).toEqual({ route: "project-memory", key: "/decisions/x.md" });
    expect(splitRoute("/workspacex/a")).toBeNull();
    expect(splitRoute("/private")).toEqual({ route: "private", key: "/" });
  });
  test("project-memory writes become proposals; escapes and other agents' private memory are denied", () => {
    const w = r.resolve("/project-memory/decisions/x.md", "write");
    expect(w.ok && w.mode).toBe("proposal");
    expect(r.resolve("/workspace/../etc/passwd", "read").ok).toBe(false);
    expect(r.resolve(String.raw`/workspace/a\..\..\x`, "read").ok).toBe(false);
    expect(r.resolve("/private/dev-02/notes.md", "read").ok).toBe(false);
    const own = r.resolve("/private/notes.md", "write");
    expect(own.ok && own.realPath.replace(/\\/g, "/")).toContain("/p/dev-01/private/notes.md");
  });
});

describe("promotion", () => {
  test("auto-accepts qa_verified, dedupes, quarantines external, reviews conflicts, supersedes", () => {
    const dir = vault();
    const store = new MemoryStore(":memory:");
    indexVault(store, dir);
    const pr = new Promoter(dir, store);
    const base = { type: "decision", author: "agt_dev1" } as const;
    expect(
      pr.propose({
        ...base,
        path: "decisions/dec-0002-cache.md",
        title: "Cache tokens",
        body: "Tokens cached in Redis for 5 minutes",
        provenance: "qa_verified",
      }).status,
    ).toBe("accepted");
    expect(
      pr.propose({
        ...base,
        path: "decisions/dec-0003.md",
        title: "Use Postgres",
        body: "We store orders in PostgreSQL with the `orders` table. See [[problem-statement]].",
        provenance: "qa_verified",
      }).status,
    ).toBe("duplicate");
    expect(
      pr.propose({
        ...base,
        path: "sources/web-fact.md",
        title: "Web",
        body: "Some blog says MySQL is faster",
        provenance: "external_web",
      }).status,
    ).toBe("quarantined");
    expect(store.searchFts(["MySQL"], 5)).toHaveLength(0); // quarantined facts are not retrieved
    const c = pr.propose({
      ...base,
      path: "decisions/dec-0004-mysql.md",
      title: "Use MySQL",
      body: "We store orders in MySQL with the orders table",
      provenance: "debate_judge",
    });
    expect(c.status).toBe("needs_review");
    const p = {
      ...base,
      path: "decisions/dec-0004-mysql.md",
      title: "Use MySQL",
      body: "We store orders in MySQL with the orders table",
      provenance: "debate_judge" as const,
    };
    const done = pr.review(p, "supersede", "decisions/dec-0001-postgres.md");
    expect(done.status).toBe("accepted");
    const old = parseNote(readFileSync(join(dir, "decisions", "dec-0001-postgres.md"), "utf8")).meta!;
    expect(old.status).toBe("superseded");
    expect(old.superseded_by).toBe("dec-0004-mysql");
  });
});

describe("code graph", () => {
  const { CodeGraph, parseGraph } = require("../src/graph.ts") as typeof import("../src/graph.ts");
  // Graphify-style node-link JSON (edges under `links`, Graphify field names).
  const g = new CodeGraph(
    parseGraph({
      nodes: [
        { id: "f1", label: "orders.ts", file_type: "file", source_file: "src/orders.ts" },
        { id: "s1", label: "createOrder", file_type: "function", source_file: "src/orders.ts", source_location: "L12" },
        { id: "s2", label: "saveOrder", file_type: "function", source_file: "src/db.ts" },
        { id: "s3", label: "Pool", file_type: "class", source_file: "src/db.ts" },
      ],
      links: [
        { source: "f1", target: "s1", relation: "contains" },
        { source: "s1", target: "s2", relation: "calls" },
        { source: "s2", target: "s3", relation: "references" },
      ],
    }),
  );
  test("find / neighbours / path / hints", () => {
    expect(g.find("createorder")[0]?.line).toBe(12);
    expect(
      g
        .neighbours("s1")
        .map((n) => n.node.label)
        .sort(),
    ).toEqual(["orders.ts", "saveOrder"]);
    expect(g.path("f1", "s3")?.map((p) => p.node.label)).toEqual(["orders.ts", "createOrder", "saveOrder", "Pool"]);
    expect(g.symbolsFor("change createOrder", 5)).toEqual(expect.arrayContaining(["createOrder", "saveOrder"]));
    expect(g.contextFor(["createOrder"])).toContain("→ calls saveOrder");
  });
});
