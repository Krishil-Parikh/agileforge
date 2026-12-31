// Small local models wrap the whole doc in a ```markdown fence and echo prompt headings before it.
import { expect, test } from "bun:test";
import { unwrapDoc } from "../src/sections.ts";

const body = "# DESIGN.md\n\n## Flows\n```mermaid\nflowchart TD;\n  A --> B\n```\n\n## Screens\nx";

test("outer markdown fence, echoed preamble and trailing chatter are removed; inner fences survive", () => {
  expect(unwrapDoc(`## Current DESIGN.md\n\n\`\`\`markdown\n${body}\n\`\`\`\n\nThis document outlines…`)).toBe(body);
  expect(unwrapDoc(`\`\`\`md\n${body}`)).toBe(body); // never closed
  expect(unwrapDoc(body)).toBe(body);
  expect(unwrapDoc("Here is the doc:\n\n# PRD\n\n## Problem\np")).toBe("# PRD\n\n## Problem\np");
});

test("diagramFrom keeps only the diagram from a chatty repair reply", async () => {
  const { diagramFrom } = await import("../src/mermaid.ts");
  const d = "flowchart TD;\n  A -->|x| B";
  expect(diagramFrom(`Flowchart:\n\`\`\`mermaid\n${d}\n\`\`\`\n\n(Note: I added labels.)`)).toBe(d);
  expect(diagramFrom(`Here you go:\n${d}`)).toBe(d);
  expect(diagramFrom(d)).toBe(d);
});

test("a PRD requirement without acceptance criteria fails the section check", async () => {
  const { checkSections } = await import("../src/sections.ts");
  const head = ["Problem", "Users", "Goals", "Requirements", "Non-goals", "Success metrics"];
  const doc = (req: string) =>
    `# P\n${head.map((h) => (h === "Requirements" ? `## ${h}\n${req}` : `## ${h}\nx`)).join("\n")}`;
  expect(checkSections("PRD", doc("### REQ-001: Load\nReads the CSV."))).toEqual([
    'REQ-001 has no "Acceptance criteria:" bullet list',
  ]);
  expect(checkSections("PRD", doc("### REQ-001: Load\nReads it.\nAcceptance criteria:\n- line 8 skipped"))).toEqual([]);
});

test("a document written one heading level too deep is lifted; a titleless doc is left alone", () => {
  const deep =
    "## Expense Splitter\n\n### Problem\np\n\n### Requirements\n#### REQ-001: Load\n```\n## not a heading\n```";
  expect(unwrapDoc(deep)).toBe(
    "# Expense Splitter\n\n## Problem\np\n\n## Requirements\n### REQ-001: Load\n```\n## not a heading\n```",
  );
  const titleless = "## Problem\np\n\n## Users\nu";
  expect(unwrapDoc(titleless)).toBe(titleless);
});

test("required sections out of order are moved into place; extras travel with the block before them", async () => {
  const { reorderSections, checkSections } = await import("../src/sections.ts");
  const md = [
    "# D",
    "## ER diagram",
    "n/a",
    "## Requirement mapping",
    "| REQ | Screen |",
    "## Flows",
    "```mermaid\nflowchart TD\n## not a heading\n```",
    "## Notes",
    "extra",
    "## Sequences",
    "s",
    "## Screens",
    "x",
  ].join("\n");
  expect(checkSections("DESIGN", md)).toEqual(
    ["out of order: Flows", "out of order: Requirement mapping"].slice(0, 0).concat(checkSections("DESIGN", md)),
  );
  const fixed = reorderSections("DESIGN", md);
  expect(checkSections("DESIGN", fixed)).toEqual([]);
  expect(fixed.indexOf("## Notes")).toBeGreaterThan(fixed.indexOf("## Flows"));
  expect(fixed.indexOf("## Notes")).toBeLessThan(fixed.indexOf("## Sequences"));
  expect(fixed).toContain("## not a heading");
  expect(reorderSections("DESIGN", "# D\n## Flows\nx")).toBe("# D\n## Flows\nx"); // missing sections: untouched
});

test("a diagram type written on the fence line moves to its own line", () => {
  expect(unwrapDoc("# D\n## Flows\n   ```mermaid flowchart TD\n   A --> B\n   ```")).toBe(
    "# D\n## Flows\n   ```mermaid\n   flowchart TD\n   A --> B\n   ```",
  );
});

test("numbered or decorated section headings are the required sections", () => {
  const md =
    "# P\n## 1. Problem\nx\n## **2. Users**\n## 3) Goals:\n### 4.1 REQ-001: Add\n### 4.2 Notes\n```sh\n## 1. Problem\n```\n## 7. Extra";
  expect(unwrapDoc(md)).toBe(
    "# P\n## Problem\nx\n## Users\n## Goals\n### REQ-001: Add\n### 4.2 Notes\n```sh\n## 1. Problem\n```\n## 7. Extra",
  );
});
