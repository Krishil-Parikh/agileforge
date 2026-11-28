// First-run provider setup (used by `virtualpod setup`): find what this machine can actually use — Gemini models the
// key can call, local Ollama models — and write a model chain from it. Each Gemini model has its own free daily
// quota, so chaining every available Flash model multiplies the free tier; Ollama is the always-there fallback.
// Lives in packages/llm because only this package talks to model providers.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agileforgeHome } from "./models/catalog.user.ts";
import { PROFILES } from "./types.ts";

export interface GeminiModel {
  id: string;
  contextWindow: number;
  maxOutputTokens: number;
  thinking: boolean;
}

const GEMINI = "https://generativelanguage.googleapis.com/v1beta";

/** Models this key can call with generateContent. Throws with Google's message on a bad key. */
export async function listGeminiModels(key: string, f: typeof fetch = fetch): Promise<GeminiModel[]> {
  const res = await f(`${GEMINI}/models?pageSize=200`, { headers: { "x-goog-api-key": key } });
  const body = (await res.json().catch(() => ({}))) as {
    error?: { message?: string };
    models?: {
      name: string;
      inputTokenLimit?: number;
      outputTokenLimit?: number;
      thinking?: boolean;
      supportedGenerationMethods?: string[];
    }[];
  };
  if (!res.ok) throw new Error(body.error?.message ?? `Google answered ${res.status}`);
  return (body.models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => ({
      id: m.name.replace(/^models\//, ""),
      contextWindow: m.inputTokenLimit ?? 1_048_576,
      maxOutputTokens: m.outputTokenLimit ?? 65_536,
      thinking: !!m.thinking,
    }));
}

/**
 * The chain to use: stable Gemini 3+ Flash models (no preview/experimental/image/audio/tts/live variants), newest
 * first, full Flash before Flash-Lite of the same version. Gemini 2.x is closed to new keys and Pro has no free quota.
 */
export function chooseGeminiChain(models: readonly GeminiModel[]): GeminiModel[] {
  const ok = models
    .map((m) => ({ m, v: /^gemini-(\d+(?:\.\d+)?)-flash(-lite)?$/.exec(m.id) }))
    .filter((x): x is { m: GeminiModel; v: RegExpExecArray } => !!x.v && Number(x.v[1]) >= 3);
  return ok.sort((a, b) => Number(b.v[1]) - Number(a.v[1]) || Number(!!a.v[2]) - Number(!!b.v[2])).map((x) => x.m);
}

/** Installed Ollama models, or null when Ollama is not running. */
export async function detectOllama(
  f: typeof fetch = fetch,
  base = process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434",
): Promise<string[] | null> {
  try {
    const res = await f(`${base.replace(/\/$/, "")}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const body = (await res.json()) as { models?: { name: string }[] };
    return (body.models ?? []).map((m) => m.name);
  } catch {
    return null;
  }
}

/** Can this installed Ollama model call tools? null when Ollama does not say (old versions) or is unreachable. */
export async function ollamaToolSupport(
  model: string,
  f: typeof fetch = fetch,
  base = process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434",
): Promise<boolean | null> {
  try {
    const res = await f(`${base.replace(/\/$/, "")}/api/show`, {
      method: "POST",
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const caps = ((await res.json()) as { capabilities?: string[] }).capabilities;
    return caps ? caps.includes("tools") : null;
  } catch {
    return null;
  }
}

/** Context window agents get from a local model (system prompt + tools + task + history need far more than 4096). */
export const OLLAMA_AGENT_CONTEXT = 16_384;

/** `qwen2.5-coder:7b` → `qwen2.5-coder-16k:7b` (the same naming people use by hand, e.g. qwen3-16k). */
export function contextVariantName(model: string, ctx = OLLAMA_AGENT_CONTEXT): string {
  const [name, tag] = model.split(":");
  const k = `${Math.round(ctx / 1024)}k`;
  return `${name}-${k}${tag && tag !== "latest" ? `:${tag}` : ""}`;
}

/**
 * Ollama's OpenAI-compatible endpoint (the one agents use) runs every model at the server default context, 4096
 * tokens unless OLLAMA_CONTEXT_LENGTH was set before Ollama started, and ignores per-request num_ctx. Prompts are cut
 * silently (live run: every developer turn was exactly 4096 input tokens and the model lost its tools). A variant
 * whose Modelfile sets num_ctx shares the weights (nothing is downloaded) and is honoured by that endpoint.
 * Returns the model to use: the original when it already has a large enough num_ctx, else the variant.
 */
export async function ensureContextVariant(
  model: string,
  ctx = OLLAMA_AGENT_CONTEXT,
  f: typeof fetch = fetch,
  base = process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434",
): Promise<string> {
  const url = base.replace(/\/$/, "");
  const show = await f(`${url}/api/show`, { method: "POST", body: JSON.stringify({ model }) });
  if (show.ok) {
    const params = ((await show.json()) as { parameters?: string }).parameters ?? "";
    const have = Number(/num_ctx\s+(\d+)/.exec(params)?.[1] ?? 0);
    if (have >= ctx) return model;
  }
  const variant = contextVariantName(model, ctx);
  const res = await f(`${url}/api/create`, {
    method: "POST",
    body: JSON.stringify({ model: variant, from: model, parameters: { num_ctx: ctx }, stream: false }),
  });
  if (!res.ok) throw new Error(`could not create ${variant}: ${res.status} ${await res.text()}`);
  return variant;
}

/** ~/.agileforge/llm.yaml for the chosen chain: every profile primary = first, the rest as fallbacks, Ollama last. */
export function llmYaml(chain: readonly string[], ollama: boolean | string): string {
  const ref = (provider: string, model: string) => `{ provider: ${provider}, model: ${JSON.stringify(model)} }`;
  const local = typeof ollama === "string" ? ollama : "auto";
  const all = [...chain.map((m) => ref("google", m)), ...(ollama ? [ref("ollama", local)] : [])];
  if (!all.length) throw new Error("no usable model: add a Gemini key or start Ollama");
  const [primary, ...fallbacks] = all;
  const lines = [
    "# Written by `virtualpod setup`. Every Gemini model below has its own free daily quota, so the chain spreads",
    "# work across them before falling back to local Ollama. Re-run `virtualpod setup` to rebuild it.",
    "profiles:",
    ...PROFILES.map(
      (p) =>
        `  ${`${p}:`.padEnd(10)} { primary: ${primary}, fallbacks: [ ${fallbacks.join(", ")} ]${p === "advisor" ? ", reasoning: high" : ""} }`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

/** Merge the chain's models into ~/.agileforge/models.json. */
export function writeModelEntries(models: readonly GeminiModel[], path = join(agileforgeHome(), "models.json")): void {
  const cur = existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as { models: Record<string, unknown>[] })
    : { models: [] as Record<string, unknown>[] };
  for (const m of models) {
    const prev = cur.models.find((x) => x.provider === "google" && x.id === m.id);
    const entry = {
      provider: "google",
      id: m.id,
      contextWindow: m.contextWindow,
      maxOutputTokens: m.maxOutputTokens,
      reasoning: m.thinking,
      tools: true,
      vision: true,
      // Estimated paid-tier prices ($/1M tokens) so budget caps stay meaningful if billing is turned on; a price
      // already in models.json is kept.
      price:
        (prev?.price as unknown) ??
        (/-lite$/.test(m.id)
          ? { input: 0.1, output: 0.4, cachedInput: 0.025 }
          : { input: 0.5, output: 3, cachedInput: 0.125 }),
    };
    if (prev) Object.assign(prev, entry);
    else cur.models.push(entry);
  }
  writeFileSync(path, `${JSON.stringify(cur, null, 2)}\n`);
}
