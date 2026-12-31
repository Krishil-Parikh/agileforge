// Limits and prices of OpenRouter's models, read once from its public model list, so any model id can be used without
// adding it to the catalog. models.json and the built-in entries win over the list.
import type { ModelCatalog, ModelInfo } from "../models/catalog.ts";

/**
 * OpenRouter reserves credit for the whole max_tokens before it answers, and some models allow over 200K. Asking for
 * that much would be refused on a small balance ("You requested up to … tokens, but can only afford …").
 */
export const OPENROUTER_MAX_OUTPUT = 32_768;

interface ListedModel {
  id: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string; input_cache_read?: string };
  top_provider?: { context_length?: number | null; max_completion_tokens?: number | null };
  supported_parameters?: string[];
  architecture?: { input_modalities?: string[] };
  reasoning?: { mandatory?: boolean } | null;
}

export function toModelInfo(m: ListedModel): ModelInfo {
  const context = m.top_provider?.context_length ?? m.context_length ?? 32_768;
  const perMillion = (v?: string) => Math.max(0, Number(v ?? 0) || 0) * 1_000_000;
  const params = m.supported_parameters ?? [];
  return {
    provider: "openrouter",
    id: m.id,
    kind: "chat",
    contextWindow: context,
    maxOutputTokens: Math.min(m.top_provider?.max_completion_tokens ?? OPENROUTER_MAX_OUTPUT, OPENROUTER_MAX_OUTPUT),
    reasoning: params.includes("reasoning"),
    ...(m.reasoning?.mandatory ? { alwaysReasons: true } : {}),
    tools: params.includes("tools"),
    vision: m.architecture?.input_modalities?.includes("image") ?? false,
    price: {
      input: perMillion(m.pricing?.prompt),
      output: perMillion(m.pricing?.completion),
      cachedInput: perMillion(m.pricing?.input_cache_read ?? m.pricing?.prompt),
    },
  };
}

export class OpenRouterModels {
  private listed: Promise<Map<string, ModelInfo>> | null = null;

  constructor(
    private readonly base: string,
    private readonly catalog: ModelCatalog,
    private readonly f?: typeof fetch,
  ) {}

  async info(id: string): Promise<ModelInfo | undefined> {
    const known = this.catalog.get({ provider: "openrouter", model: id });
    if (known) return known;
    const found = (await this.load()).get(id);
    if (found) this.catalog.add(found);
    return found;
  }

  async list(): Promise<string[]> {
    return [...(await this.load()).values()].filter((m) => m.tools).map((m) => m.id);
  }

  private load(): Promise<Map<string, ModelInfo>> {
    this.listed ??= this.fetchList().catch(() => {
      this.listed = null; // offline: ask again next time
      return new Map();
    });
    return this.listed;
  }

  private async fetchList(): Promise<Map<string, ModelInfo>> {
    const r = await (this.f ?? fetch)(`${this.base}/models`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`OpenRouter answered ${r.status}`);
    const { data = [] } = (await r.json()) as { data?: ListedModel[] };
    return new Map(data.map((m) => [m.id, toModelInfo(m)]));
  }
}
