// Ollama rejects a tools request to a model without tool support ("does not support tools"), and every agent turn
// sends tools: `auto` must never pick such a model (deepseek-coder ranks high on the coder preference list).
import { expect, test } from "bun:test";
import { parse } from "yaml";
import { ModelCatalog } from "../src/models/catalog.ts";
import { OllamaProvider } from "../src/providers/ollama.ts";
import { llmYaml, ollamaToolSupport } from "../src/setup.ts";

const caps: Record<string, string[] | undefined> = {
  "deepseek-coder:6.7b": ["completion"],
  "qwen2.5-coder:7b": ["completion", "tools", "insert"],
  "old-model:latest": undefined,
};
const fakeOllama = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  if (u.endsWith("/api/tags"))
    return Response.json({ models: Object.keys(caps).map((name) => ({ name, details: { family: "llama" } })) });
  if (u.endsWith("/api/show")) {
    const { model } = JSON.parse(String(init?.body)) as { model: string };
    return Response.json(caps[model] ? { capabilities: caps[model] } : {});
  }
  return new Response("no", { status: 404 });
}) as typeof fetch;

test("tool-capable models only; unknown capabilities (old Ollama) are given the benefit of the doubt", async () => {
  const p = new OllamaProvider({ catalog: new ModelCatalog(), fetch: fakeOllama, host: "http://x" });
  expect(await p.listModels()).toContain("deepseek-coder:6.7b");
  expect(await p.listToolModels()).toEqual(["qwen2.5-coder:7b", "old-model:latest"]);
  expect(await ollamaToolSupport("deepseek-coder:6.7b", fakeOllama, "http://x")).toBe(false);
  expect(await ollamaToolSupport("qwen2.5-coder:7b", fakeOllama, "http://x")).toBe(true);
  expect(await ollamaToolSupport("old-model:latest", fakeOllama, "http://x")).toBeNull();
});

test("llm.yaml can pin one local model for every profile", () => {
  const y = parse(llmYaml([], "qwen2.5-coder:7b")) as {
    profiles: Record<string, { primary: { provider: string; model: string }; fallbacks: unknown[] }>;
  };
  expect(y.profiles.dev!.primary).toEqual({ provider: "ollama", model: "qwen2.5-coder:7b" });
  expect(y.profiles.judge!.fallbacks).toEqual([]);
});

test("context variant: created once with num_ctx, reused when the model already has a big enough window", async () => {
  const { contextVariantName, ensureContextVariant } = await import("../src/setup.ts");
  expect(contextVariantName("qwen2.5-coder:7b")).toBe("qwen2.5-coder-16k:7b");
  expect(contextVariantName("llama3.1:latest")).toBe("llama3.1-16k");
  const created: unknown[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const body = JSON.parse(String(init?.body));
    if (u.endsWith("/api/show"))
      return Response.json(body.model === "big:1b" ? { parameters: "num_ctx                        32768" } : {});
    if (u.endsWith("/api/create")) {
      created.push(body);
      return Response.json({ status: "success" });
    }
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  expect(await ensureContextVariant("qwen2.5-coder:7b", 16_384, f, "http://x")).toBe("qwen2.5-coder-16k:7b");
  expect(created).toEqual([
    { model: "qwen2.5-coder-16k:7b", from: "qwen2.5-coder:7b", parameters: { num_ctx: 16_384 }, stream: false },
  ]);
  expect(await ensureContextVariant("big:1b", 16_384, f, "http://x")).toBe("big:1b");
  expect(created.length).toBe(1);
});
