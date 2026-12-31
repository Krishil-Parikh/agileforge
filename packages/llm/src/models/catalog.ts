// Known models: context window, prices (USD per 1M tokens), capabilities.
// Gemini entries come from the same source pi-ai's catalog generator uses (models.dev, fetched 2026-11-21;
// see vendor/pi/ai/… catalog/providers/google.ts). Ollama models are local: price 0, limits discovered at runtime.
import type { ModelRef } from "../types.ts";

export interface ModelInfo {
  provider: string;
  id: string;
  kind: "chat" | "embedding";
  contextWindow: number;
  maxOutputTokens: number;
  reasoning: boolean;
  /** Reasoning cannot be switched off. */
  alwaysReasons?: boolean;
  tools: boolean;
  vision: boolean;
  /** USD per 1M tokens. */
  price: { input: number; output: number; cachedInput: number };
  /** Embedding dimension, for embedding models. */
  dim?: number;
}

const gemini = (
  id: string,
  input: number,
  output: number,
  cachedInput: number,
  extra: Partial<ModelInfo> = {},
): ModelInfo => ({
  provider: "google",
  id,
  kind: "chat",
  contextWindow: 1_048_576,
  maxOutputTokens: 65_536,
  reasoning: true,
  tools: true,
  vision: true,
  price: { input, output, cachedInput },
  ...extra,
});

export const BUILTIN_MODELS: ModelInfo[] = [
  gemini("gemini-2.5-pro", 1.25, 10, 0.125),
  gemini("gemini-2.5-flash", 0.3, 2.5, 0.03),
  gemini("gemini-2.5-flash-lite", 0.1, 0.4, 0.01),
  gemini("gemini-3.1-pro-preview", 2, 12, 0.2),
  gemini("gemini-3.5-flash", 1.5, 9, 0.15),
  gemini("gemini-3.5-flash-lite", 0.3, 2.5, 0.03),
  gemini("gemini-3.1-flash-lite", 0.25, 1.5, 0.025),
  {
    provider: "google",
    id: "gemini-embedding-001",
    kind: "embedding",
    contextWindow: 2048,
    maxOutputTokens: 0,
    reasoning: false,
    tools: false,
    vision: false,
    price: { input: 0.15, output: 0, cachedInput: 0 },
    dim: 3072,
  },
  {
    provider: "local",
    id: "Xenova/bge-small-en-v1.5",
    kind: "embedding",
    contextWindow: 512,
    maxOutputTokens: 0,
    reasoning: false,
    tools: false,
    vision: false,
    price: { input: 0, output: 0, cachedInput: 0 },
    dim: 384,
  },
  {
    // 100milionseek's free DeepSeek (GET /v1/models, 2026-11-29). Free within the daily allowance, so price 0.
    provider: "hms",
    id: "deepseek-v4.1-flash-free",
    kind: "chat",
    contextWindow: 198_000,
    maxOutputTokens: 65_536,
    reasoning: true,
    tools: true,
    vision: false,
    price: { input: 0, output: 0, cachedInput: 0 },
  },
  {
    // GET openrouter.ai/api/v1/models, 2026-12-31. Other OpenRouter models are looked up when first used.
    provider: "openrouter",
    id: "qwen/qwen3.8-27b",
    kind: "chat",
    contextWindow: 262_144,
    maxOutputTokens: 32_768,
    reasoning: true,
    tools: true,
    vision: true,
    price: { input: 0.06, output: 1.96, cachedInput: 0.059 },
  },
  {
    provider: "fake",
    id: "fake-model",
    kind: "chat",
    contextWindow: 128_000,
    maxOutputTokens: 8192,
    reasoning: false,
    tools: true,
    vision: false,
    price: { input: 1, output: 2, cachedInput: 0.1 },
  },
];

/** Defaults applied to any Ollama model not described explicitly. */
export function ollamaModelInfo(id: string, contextWindow = 32_768): ModelInfo {
  const embedding = isEmbeddingModelName(id);
  return {
    provider: "ollama",
    id,
    kind: embedding ? "embedding" : "chat",
    contextWindow,
    maxOutputTokens: embedding ? 0 : 8192,
    reasoning: /qwen3|deepseek-r1|qwq|gpt-oss/i.test(id),
    tools: !embedding,
    vision: /llava|vision|gemma3|qwen2\.5vl|llama3\.2-vision/i.test(id),
    price: { input: 0, output: 0, cachedInput: 0 },
  };
}

export function isEmbeddingModelName(id: string): boolean {
  return /embed|minilm|bge-|\be5-|gte-|snowflake-arctic-embed|granite-embedding/i.test(id);
}

export class ModelCatalog {
  private byKey = new Map<string, ModelInfo>();

  constructor(models: ModelInfo[] = BUILTIN_MODELS) {
    for (const m of models) this.add(m);
  }

  add(m: ModelInfo): void {
    this.byKey.set(`${m.provider}/${m.id}`, m);
  }

  /** Looks up a model; Ollama models get defaults so unknown local models still work. */
  get(ref: ModelRef): ModelInfo | undefined {
    const m = this.byKey.get(`${ref.provider}/${ref.model}`);
    if (m) return m;
    if (ref.provider === "ollama") return ollamaModelInfo(ref.model);
    return undefined;
  }

  list(provider?: string): ModelInfo[] {
    const all = [...this.byKey.values()];
    return provider ? all.filter((m) => m.provider === provider) : all;
  }
}
