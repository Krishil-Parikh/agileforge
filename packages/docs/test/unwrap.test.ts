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
