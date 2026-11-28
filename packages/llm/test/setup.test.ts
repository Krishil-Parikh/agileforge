// `virtualpod setup` helpers: model discovery, chain choice, Ollama detection, generated config.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { chooseGeminiChain, detectOllama, listGeminiModels, llmYaml, writeModelEntries } from "../src/setup.ts";

const m = (id: string) => ({ id, contextWindow: 1_048_576, maxOutputTokens: 65_536, thinking: true });

test("chain: stable Gemini 3+ Flash only, newest first, Flash before Flash-Lite", () => {
  const ids = [
    "gemini-2.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-3.1-pro-preview",
    "gemini-3.8-flash-image",
    "gemini-3.7-flash-preview-tts",
    "gemma-3-27b-it",
  ].map(m);
  expect(chooseGeminiChain(ids).map((x) => x.id)).toEqual([
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
  ]);
});

test("listGeminiModels keeps generateContent models and surfaces Google's error on a bad key", async () => {
  const ok = (async () =>
    new Response(
      JSON.stringify({
        models: [
          {
            name: "models/gemini-3.8-flash",
            inputTokenLimit: 100,
            outputTokenLimit: 10,
            thinking: true,
            supportedGenerationMethods: ["generateContent"],
          },
          { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
        ],
      }),
    )) as unknown as typeof fetch;
  expect(await listGeminiModels("k", ok)).toEqual([
    { id: "gemini-3.8-flash", contextWindow: 100, maxOutputTokens: 10, thinking: true },
  ]);
  const bad = (async () =>
    new Response(JSON.stringify({ error: { message: "API key not valid." } }), {
      status: 400,
    })) as unknown as typeof fetch;
  await expect(listGeminiModels("k", bad)).rejects.toThrow("API key not valid.");
});

test("Ollama detection: model names, or null when it is not running", async () => {
  const up = (async () =>
    new Response(JSON.stringify({ models: [{ name: "qwen2.5-coder:7b" }] }))) as unknown as typeof fetch;
  expect(await detectOllama(up, "http://x")).toEqual(["qwen2.5-coder:7b"]);
  const down = (async () => {
    throw new Error("ECONNREFUSED");
  }) as unknown as typeof fetch;
  expect(await detectOllama(down, "http://x")).toBeNull();
});

test("llm.yaml: every profile, chain as primary + fallbacks, Ollama last; models.json merged", () => {
  const y = parse(llmYaml(["gemini-3.8-flash", "gemini-3.5-flash-lite"], true)) as {
    profiles: Record<
      string,
      { primary: { model: string }; fallbacks: { provider: string; model: string }[]; reasoning?: string }
    >;
  };
  expect(Object.keys(y.profiles).sort()).toEqual(["advisor", "architect", "cheap", "dev", "judge", "utility"]);
  expect(y.profiles.dev!.primary.model).toBe("gemini-3.8-flash");
  expect(y.profiles.dev!.fallbacks.map((f) => f.model)).toEqual(["gemini-3.5-flash-lite", "auto"]);
  expect(y.profiles.advisor!.reasoning).toBe("high");
  expect(() => llmYaml([], false)).toThrow();

  const path = join(mkdtempSync(join(tmpdir(), "af-setup-")), "models.json");
  writeFileSync(
    path,
    JSON.stringify({
      models: [{ provider: "google", id: "gemini-3.8-flash", price: { input: 9, output: 9, cachedInput: 0 } }],
    }),
  );
  writeModelEntries([m("gemini-3.8-flash"), m("gemini-3.5-flash-lite")], path);
  const out = JSON.parse(readFileSync(path, "utf8")) as { models: { id: string; price: { input: number } }[] };
  expect(out.models.map((x) => x.id)).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
  expect(out.models[0]!.price.input).toBe(9); // a price the user set is kept
  expect(out.models[1]!.price.input).toBe(0.1);
});
