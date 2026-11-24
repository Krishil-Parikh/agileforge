// Consistency (P8-15): REQ coverage, ER ↔ DDL, DESIGN APIs ↔ TA paths, and the fix loop.
import { expect, test } from "bun:test";
import {
  checkConsistency,
  type DocAuthor,
  type DocSet,
  extractApiRefs,
  extractErEntities,
  fixConsistency,
} from "../src/index.ts";

const PRD = ["# p", "## Requirements", "### REQ-001: Place order", "x", "### REQ-002: Cancel", "x"].join("\n");
const TA = [
  "## APIs",
  "```yaml",
  "paths:",
  "  /orders:",
  "    post: {}",
  "  /orders/{id}/cancel:",
  "    post: {}",
  "```",
  "## Database schema",
  "```sql",
  "CREATE TABLE orders (id TEXT);",
  "CREATE TABLE order_items (id TEXT);",
  "```",
  "## Requirement mapping",
  "| REQ-001 | api |",
  "| REQ-002 | api |",
].join("\n");
const DESIGN = [
  "## ER diagram",
  "```mermaid",
  "erDiagram",
  "ORDERS ||--o{ ORDER_ITEMS : has",
  "```",
  "## Flows",
  "users place orders",
  "## Sequences",
  "A->>B: POST /orders",
  "C->>B: POST /orders/9/cancel",
  "## Screens",
  "Home lists orders",
  "## Requirement mapping",
  "| REQ-001 | Home |",
  "| REQ-002 | Home |",
].join("\n");

const set = (): DocSet => ({ prd: PRD, ta: TA, design: DESIGN });

test("extractErEntities and extractApiRefs", () => {
  expect(extractErEntities(DESIGN)).toEqual(["ORDERS", "ORDER_ITEMS"]);
  expect(extractErEntities("```mermaid\nerDiagram\nX {\nstring id\n}\n```")).toEqual(["X"]);
  expect(extractApiRefs("POST /orders then get /health; see PUT /orders/{id}")).toEqual([
    { method: "POST", path: "/orders" },
    { method: "GET", path: "/health" },
    { method: "PUT", path: "/orders/{id}" },
  ]);
});

test("a coherent document set passes; each break names the doc to fix", () => {
  expect(checkConsistency(set())).toEqual([]);

  const s = set();
  s.design = DESIGN.replace("| REQ-002 | Home |", "");
  expect(checkConsistency(s)).toEqual([
    { check: "req-coverage", doc: "DESIGN", detail: "REQ-002 missing from DESIGN.md" },
  ]);

  s.design = DESIGN;
  s.ta = TA.replace("CREATE TABLE order_items (id TEXT);", "");
  const f = checkConsistency(s);
  expect(f).toHaveLength(1);
  expect(f[0]).toMatchObject({ check: "er-ddl", doc: "TA", detail: expect.stringContaining("ORDER_ITEMS") });

  s.ta = TA.replace("  /orders/{id}/cancel:", "  /things/{id}/cancel:");
  const g = checkConsistency(s);
  expect(g).toHaveLength(1);
  expect(g[0]).toMatchObject({ check: "api-ta", doc: "TA", detail: expect.stringContaining("/orders/9/cancel") });
});

function stubAuthor(replies: Record<string, string[]>): { calls: string[]; a: DocAuthor } {
  const idx: Record<string, number> = {};
  const calls: string[] = [];
  return {
    calls,
    a: {
      render: (_n, v) =>
        `consistency::${v.doc}::${v.findings}::${v.others?.includes("TECHNICAL_APPROACH.md") ? "HAS-OTHERS" : ""}`,
      write: async (prompt, purpose) => {
        calls.push(`${purpose}|${prompt}`);
        const list = replies[purpose] ?? [];
        const i = idx[purpose] ?? 0;
        idx[purpose] = i + 1;
        return list[i] ?? list[list.length - 1] ?? "";
      },
    },
  };
}

test("fixConsistency adopts a good rewrite and re-checks clean", async () => {
  const s = set();
  s.design = s.design.replace("| REQ-002 | Home |", "");
  const stub = stubAuthor({ "doc-consistency:DESIGN": [DESIGN] });
  const r = await fixConsistency(s, stub.a);
  expect(r.remaining).toEqual([]);
  expect(r.docs.design).toBe(DESIGN);
  expect(stub.calls[0]).toContain("REQ-002 missing from DESIGN.md");
  expect(stub.calls[0]).toContain("HAS-OTHERS"); // read-only other docs included
});

test("fixConsistency rejects rewrites that break sections and stops at the round cap", async () => {
  const s = set();
  s.ta = s.ta.replace("| REQ-002 | api |", "");
  const stub = stubAuthor({ "doc-consistency:TA": ["nonsense without headings", "still nonsense"] });
  const r = await fixConsistency(s, stub.a, { maxRounds: 2 });
  expect(r.rounds).toBe(2);
  expect(r.docs.ta).toBe(s.ta);
  expect(r.remaining).toHaveLength(1);
  expect(stub.calls).toHaveLength(2);
});
