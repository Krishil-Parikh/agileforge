// First-run setup for OpenRouter: the keys come from OPENROUTER_API_KEY in `.env` (several, comma separated); this
// tries each one on the chosen model and puts that model first. Keys are only ever reported by their position.
import {
  checkOpenRouterKeys,
  loadLLMConfig,
  OPENROUTER_DEFAULT_MODEL,
  type OpenRouterKeyCheck,
  openRouterKeys,
  putModelFirst,
} from "@agileforge/llm";
import { AppError } from "@agileforge/shared";

export interface OpenRouterStatus {
  keys: number;
  /** The model in use, or the one offered when none is. */
  model: string;
}

export function openRouterStatus(): OpenRouterStatus {
  const dev = loadLLMConfig().profiles.dev;
  const used = dev && [dev.primary, ...dev.fallbacks].find((r) => r.provider === "openrouter");
  return { keys: openRouterKeys().length, model: used?.model ?? OPENROUTER_DEFAULT_MODEL };
}

/** Keys without credit still count: they work again once topped up, and until then the fallback models answer. */
export async function configureOpenRouter(model?: string): Promise<{ chain: string[]; keys: OpenRouterKeyCheck[] }> {
  if (!openRouterKeys().length)
    throw new AppError("bad_request", "no OpenRouter key found: add OPENROUTER_API_KEY=key_1,key_2 to the .env file");
  const id = model?.trim() || openRouterStatus().model;
  const keys = await checkOpenRouterKeys(id).catch((e) => {
    throw new AppError("bad_request", e instanceof Error ? e.message : String(e));
  });
  if (keys.every((k) => k.state === "rejected"))
    throw new AppError("bad_request", "OpenRouter refused every key: check OPENROUTER_API_KEY in the .env file");
  return { chain: putModelFirst({ provider: "openrouter", model: id }), keys };
}
