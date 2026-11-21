import type { ModelCatalog } from "../models/catalog.ts";
import type { ModelRef, Usage } from "../types.ts";

/** USD for a usage record using catalog prices (per 1M tokens). Cached input is billed at the cached rate. */
export function costOf(catalog: ModelCatalog, model: ModelRef, u: Omit<Usage, "costUsd">): number {
  const info = catalog.get(model);
  if (!info) return 0;
  const uncached = Math.max(0, u.inputTokens - u.cachedInputTokens);
  const usd =
    (uncached * info.price.input + u.cachedInputTokens * info.price.cachedInput + u.outputTokens * info.price.output) /
    1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}

export const ZERO_USAGE: Usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: 0 };

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    costUsd: Math.round((a.costUsd + b.costUsd) * 1e6) / 1e6,
  };
}
