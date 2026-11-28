// The Logs screen renders a full LLM record role by role and tool/memory records as input → output.
import { expect, test } from "bun:test";
import { recordLines } from "../src/screens/Logs.tsx";

test("recordLines: LLM request messages in order, then the full response; tools as input/output", () => {
  const llm = recordLines({
    id: "1",
    ts: 0,
    kind: "llm",
    name: "proposal",
    agentId: "dev-01",
    durationMs: 1200,
    input: {
      profile: "dev",
      messages: [
        { role: "system", content: [{ type: "text", text: "You are the developer." }] },
        { role: "user", content: [{ type: "text", text: "Plan the schema." }] },
      ],
      tools: [{ name: "read" }],
    },
    output: { text: "Use SQLite.", toolCalls: [{ id: "c", name: "read", args: { path: "a" } }] },
    meta: { model: "google/gemini-3.8-flash" },
  });
  const joined = llm.join("\n");
  expect(joined.indexOf("You are the developer.")).toBeLessThan(joined.indexOf("Plan the schema."));
  expect(joined.indexOf("━━ RESPONSE ━━")).toBeGreaterThan(joined.indexOf("Plan the schema."));
  expect(joined).toContain("Use SQLite.");
  expect(joined).toContain("tools read");
  expect(joined).toContain("gemini-3.8-flash");

  const tool = recordLines({
    id: "2",
    ts: 0,
    kind: "memory",
    name: "memory_search",
    input: { q: "schema" },
    output: { content: "decisions/0001.md — sqlite" },
  }).join("\n");
  expect(tool).toContain('"q": "schema"');
  expect(tool).toContain("decisions/0001.md — sqlite");
});
