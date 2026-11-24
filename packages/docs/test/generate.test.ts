// Three-doc generation (P8-13) + section/DDL/API parsers: order, retries, prior-doc flow-through.
import { expect, test } from "bun:test";
import {
  checkSections,
  type DocAuthor,
  extractEndpoints,
  extractReqIds,
  extractRequirements,
  extractTables,
  type GenerateOptions,
  generateDoc,
  generateDocs,
  headings,
} from "../src/index.ts";

const PRD = [
  "# PRD",
  "## Problem",
  "x",
  "## Users",
  "x",
  "## Goals",
  "x",
  "## Requirements",
  "### REQ-001: Place order",
  "A user places an order.",
  "Acceptance criteria:",
  "- order id returned",
  "- inventory decremented",
  "### REQ-002: Cancel order",
  "A user cancels.",
  "Acceptance criteria:",
  "- state becomes cancelled",
  "## Non-goals",
  "x",
  "## Success metrics",
  "x",
].join("\n");

const TA = [
  "# TA",
  "## Architecture",
  "```mermaid",
  "flowchart LR",
  "A-->B",
  "```",
  "## Components",
  "### api",
  "x",
  "## Database schema",
  "```sql",
  "CREATE TABLE orders (id TEXT);",
  "CREATE TABLE IF NOT EXISTS `order_items` (id TEXT);",
  "```",
  "## APIs",
  "```yaml",
  "openapi: 3.0.0",
  "paths:",
  "  /orders:",
  "    get: {}",
  "  /orders/{id}/cancel:",
  "    post: {}",
  "components: {}",
  "```",
  "## Data flows",
  "```mermaid",
  "sequenceDiagram",
  "A->>B: hi",
  "```",
  "## Infrastructure",
  "x",
  "## Risks",
  "x",
  "## Requirement mapping",
  "| REQ | Component |",
  "x",
].join("\n");

const DESIGN = [
  "# DESIGN",
  "## ER diagram",
  "```mermaid",
  "erDiagram",
  "ORDERS ||--o{ ORDER_ITEMS : has",
  "```",
  "## Flows",
  "```mermaid",
  "flowchart TD",
  "A-->B",
  "```",
  "## Sequences",
  "```mermaid",
  "sequenceDiagram",
  "A->>B: hi",
  "```",
  "## Screens",
  "### Home",
  "x",
  "## Requirement mapping",
  "| REQ | Screen |",
  "x",
].join("\n");

const input = {
  projectName: "shop",
  problem: "orders",
  constraints: "constraint:C-1",
  decisions: "DB → postgres (0.9)",
  context: "repo: bun + sqlite",
};

/** Author stub: pops scripted documents ("" = fail an attempt). */
function author(docs: (string | (() => string))[], renderName = (n: string) => n): { calls: string[]; a: DocAuthor } {
  const calls: string[] = [];
  let i = 0;
  return {
    calls,
    a: {
      render: (name, vars) => `${renderName(name)}::${vars.prd ? "HAS-PRD" : ""}${vars.ta ? "HAS-TA" : ""}`,
      write: async (prompt, purpose) => {
        calls.push(`${purpose}|${prompt}`);
        const d = docs[i++];
        if (typeof d === "function") return d();
        if (d === undefined) throw new Error("author exhausted");
        return d === "" ? (calls.length === 1 ? "## Problem\nnope" : "still nope") : d;
      },
    },
  };
}

test("headings / checkSections catch missing and out-of-order sections", () => {
  expect(headings(PRD).slice(0, 3)).toEqual(["Problem", "Users", "Goals"]);
  expect(checkSections("PRD", PRD)).toEqual([]);
  expect(checkSections("TA", TA)).toEqual([]);
  expect(checkSections("DESIGN", DESIGN)).toEqual([]);
  const missing = PRD.replace("## Non-goals\nx", "");
  expect(checkSections("PRD", missing)).toEqual(["missing section: Non-goals"]);
  const swapped = PRD.replace("## Problem", "## TEMP").replace("## Users", "## Problem").replace("## TEMP", "## Users");
  expect(checkSections("PRD", swapped)).toEqual(["out of order: Users"]);
});

test("REQ / table / endpoint extractors", () => {
  expect(extractReqIds("see REQ-1 then REQ-007 and req-007")).toEqual(["REQ-001", "REQ-007"]);
  const reqs = extractRequirements(PRD);
  expect(reqs.map((r) => [r.id, r.title])).toEqual([
    ["REQ-001", "Place order"],
    ["REQ-002", "Cancel order"],
  ]);
  expect(reqs[0]!.description).toBe("A user places an order.");
  expect(reqs[0]!.criteria).toEqual(["- order id returned", "- inventory decremented"]);
  expect(extractTables(TA)).toEqual(["orders", "order_items"]);
  expect(extractEndpoints(TA)).toEqual(["/orders", "/orders/{id}/cancel"]);
});

test("generateDoc: first draft accepted without retry", async () => {
  const { calls, a } = author([PRD]);
  const doc = await generateDoc("PRD", a, input, {});
  expect(doc).toBe(PRD);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("doc-prd|");
});

test("generateDoc: one retry lists the problems, second failure throws", async () => {
  const { calls, a } = author(["", PRD]);
  const doc = await generateDoc("PRD", a, input, {});
  expect(doc).toBe(PRD);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toContain("doc-prd:retry|");
  expect(calls[1]).toContain("missing section:");
  const { a: a2 } = author(["", ""]);
  await expect(generateDoc("PRD", a2, input, {})).rejects.toThrow(/still invalid after retry/);
});

test("generateDocs: PRD → TA → DESIGN order, each later prompt sees the earlier documents", async () => {
  const seen: string[] = [];
  const { a } = author([PRD, TA, DESIGN]);
  const o: GenerateOptions = { onDoc: (k) => seen.push(k) };
  const set = await generateDocs(a, input, o);
  expect(set).toEqual({ prd: PRD, ta: TA, design: DESIGN });
  expect(seen).toEqual(["PRD", "TA", "DESIGN"]);
  const stub = author([PRD, TA, DESIGN]);
  await generateDocs(stub.a, input);
  const prompts = stub.calls.map((c) => c.split("|")[1]!);
  expect(prompts[0]).not.toContain("HAS-PRD");
  expect(prompts[1]).toBe("doc-ta::HAS-PRD");
  expect(prompts[2]).toBe("doc-design::HAS-PRDHAS-TA");
});
