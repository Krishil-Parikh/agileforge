// P11-07: a subagent is isolated (own throwaway session), read-only, budgeted, and returns its answer.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createKeyStore,
  createLLM,
  FakeProvider,
  fake,
  loadLLMConfig,
  ModelCatalog,
  ProviderRegistry,
} from "@agileforge/llm";
import { NoneSandbox } from "@agileforge/sandbox";
import { builtinTools } from "@agileforge/tools";
import { runSubagent } from "../src/index.ts";

test("read-only tools only; a write attempt is not even offered; the answer comes back", async () => {
  const root = mkdtempSync(join(tmpdir(), "af-sub-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "orders.ts"), "export const MAX_ORDERS = 50;\n");
  const fakeP = new FakeProvider({
    turns: [
      fake.toolCall("write", { path: "src/hack.ts", content: "x" }, "w1"), // not offered → unknown tool
      fake.toolCall("read", { path: "src/orders.ts" }, "r1"),
      fake.text("MAX_ORDERS is 50 (src/orders.ts:1)."),
    ],
  });
  const base = loadLLMConfig({ home: "/nonexistent" });
  const llm = createLLM({
    registry: new ProviderRegistry().register(fakeP),
    keys: createKeyStore({ env: {}, path: "/nonexistent" }),
    catalog: new ModelCatalog(),
    config: {
      ...base,
      profiles: { ...base.profiles, cheap: { primary: { provider: "fake", model: "fake-model" }, fallbacks: [] } },
    },
  });
  const r = await runSubagent({
    llm,
    question: "What is the order limit?",
    tools: builtinTools().pick(["read", "grep", "write", "edit", "shell"]),
    toolContext: {
      root,
      sandbox: new NoneSandbox({ writable: [root], denyRead: [], network: "none" }),
      agentId: "dev-01",
      spillDir: join(root, ".s"),
      seenTags: new Map(),
    },
    attribution: { projectId: "p", agentId: "dev-01", taskId: "T-1" },
  });
  expect(r.tools.sort()).toEqual(["grep", "read"]);
  expect(r.answer).toBe("MAX_ORDERS is 50 (src/orders.ts:1).");
  expect(r.stopReason).toBe("done");
  expect(await Bun.file(join(root, "src", "hack.ts")).exists()).toBe(false);
});
