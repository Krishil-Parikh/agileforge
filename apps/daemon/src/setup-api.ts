// First-run setup (`virtualpod setup`): what can this machine use, and write the model chain from it. The key is
// validated against Google before it is saved; llm.yaml is backed up before it is replaced. The daemon must be
// restarted afterwards to load the new key and chain (the CLI does that).
import { copyFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  agileforgeHome,
  chooseGeminiChain,
  createKeyStore,
  detectOllama,
  ensureContextVariant,
  keysPath,
  listGeminiModels,
  llmYaml,
  loadLLMConfig,
  ollamaToolSupport,
  saveKey,
  writeModelEntries,
} from "@agileforge/llm";
import { AppError } from "@agileforge/shared";
import { type HttpRouter, json } from "./http.ts";
import { configureOpenRouter, type OpenRouterStatus, openRouterStatus } from "./openrouter-setup-api.ts";

export interface SetupStatus {
  gemini: { present: boolean; source: "env" | "file" | null };
  openrouter: OpenRouterStatus;
  ollama: string[] | null;
  /** Installed Ollama models that cannot call tools (agents cannot use them). */
  ollamaNoTools: string[];
  /** The dev profile's chain as configured now: "provider/model" strings. */
  chain: string[];
  home: string;
}

const home = () => agileforgeHome();

function currentChain(): string[] {
  try {
    const dev = loadLLMConfig().profiles.dev;
    if (!dev) return [];
    return [dev.primary, ...dev.fallbacks].map((r) => `${r.provider}/${r.model}`);
  } catch {
    return [];
  }
}

export async function setupStatus(): Promise<SetupStatus> {
  const fromEnv = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"].some((n) => process.env[n]);
  let present = fromEnv;
  try {
    present ||= !!createKeyStore().get("google");
  } catch {
    /* unreadable keys.json → treat as absent */
  }
  const ollama = await detectOllama();
  const ollamaNoTools: string[] = [];
  for (const m of ollama ?? []) if ((await ollamaToolSupport(m)) === false) ollamaNoTools.push(m);
  return {
    gemini: { present, source: fromEnv ? "env" : present ? "file" : null },
    openrouter: openRouterStatus(),
    ollama,
    ollamaNoTools,
    chain: currentChain(),
    home: home(),
  };
}

/** Validate `key`, save it, and write llm.yaml + models.json for the best chain this machine can use. */
export async function configureGemini(key: string | undefined): Promise<{ chain: string[]; models: number }> {
  const k = key?.trim() || createKeyStore().get("google");
  if (!k) throw new AppError("bad_request", "no Gemini key given and none saved");
  const models = await listGeminiModels(k).catch((e) => {
    throw new AppError("bad_request", `Google rejected the key: ${e instanceof Error ? e.message : String(e)}`);
  });
  const chain = chooseGeminiChain(models);
  if (!chain.length) throw new AppError("bad_request", "this key has no Gemini 3+ Flash model available");
  if (key?.trim()) saveKey("google", key.trim(), keysPath());
  // Ollama always closes the chain: start it later and it just works; absent, it fails over instantly.
  return {
    chain: writeChain(
      chain.map((m) => m.id),
      true,
      chain,
    ),
    models: models.length,
  };
}

/** Ollama only (no Gemini key): every profile on the local model. */
export async function configureOllamaOnly(model?: string): Promise<{ chain: string[]; contextModel?: string }> {
  const installed = await detectOllama();
  if (installed === null) throw new AppError("bad_request", "Ollama is not running (start it with `ollama serve`)");
  if (!model) return { chain: writeChain([], true, []) };
  const name = installed.find((m) => m === model || m === `${model}:latest`);
  if (!name)
    throw new AppError(
      "bad_request",
      `${model} is not installed (ollama pull ${model}); installed: ${installed.join(", ") || "none"}`,
    );
  if ((await ollamaToolSupport(name)) === false)
    throw new AppError(
      "bad_request",
      `${name} cannot call tools, and every virtualpod agent works through tools. Pick a model whose ` +
        '`ollama show` lists "tools" under Capabilities, e.g. qwen2.5-coder:7b, qwen3:8b or llama3.1:8b.',
    );
  // A variant with a real context window: the OpenAI-compatible endpoint would cut every prompt at 4096 tokens.
  const local = await ensureContextVariant(name).catch((e) => {
    throw new AppError("bad_request", `${e instanceof Error ? e.message : String(e)}`);
  });
  return { chain: writeChain([], local, []), ...(local !== name ? { contextModel: local } : {}) };
}

function writeChain(
  ids: string[],
  ollama: boolean | string,
  models: Parameters<typeof writeModelEntries>[0],
): string[] {
  const path = join(home(), "llm.yaml");
  if (existsSync(path)) copyFileSync(path, `${path}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  writeFileSync(path, llmYaml(ids, ollama));
  if (models.length) writeModelEntries(models);
  return [
    ...ids.map((m) => `google/${m}`),
    ...(ollama ? [`ollama/${typeof ollama === "string" ? ollama : "auto"}`] : []),
  ];
}

export function setupRoutes(r: HttpRouter) {
  r.get("/setup/status", async () => json(await setupStatus()));
  r.post("/setup/gemini", async (req) => {
    const body = (await req.json().catch(() => ({}))) as { key?: string };
    return json(await configureGemini(body.key));
  });
  r.post("/setup/openrouter", async (req) => {
    const body = (await req.json().catch(() => ({}))) as { model?: string };
    return json(await configureOpenRouter(body.model));
  });
  r.post("/setup/ollama", async (req) => {
    const body = (await req.json().catch(() => ({}))) as { model?: string };
    return json(await configureOllamaOnly(body.model?.trim() || undefined));
  });
}
