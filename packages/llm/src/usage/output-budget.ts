// Output budget for one request: everything the context window has left, within the model's own output limit.
//   max_tokens = min(model max output, context window − estimated input − margin)
// Each model's limits come from its catalog entry (Ollama: the context the server really runs). The caller's
// maxOutputTokens is not used as a cap: on reasoning models it was spent on reasoning before the answer started
// (live run: a 4000-token backlog request returned 4000 tokens of reasoning and no text).
import type { ModelInfo } from "../models/catalog.ts";
import type { Message } from "../types.ts";
import { estimateTextTokens, estimateTokens } from "./tokens.ts";

/** Smallest budget sent; with less room than this the request is left to fail as a context overflow. */
export const MIN_OUTPUT_TOKENS = 256;

/**
 * The estimate is ~4 chars/token, and code or JSON often runs nearer 3, so the margin grows with the input
 * (25% of it) on top of a fixed 1024 for chat-template and tool-schema overhead.
 */
export function outputBudget(
  info: Pick<ModelInfo, "contextWindow" | "maxOutputTokens">,
  messages: Message[],
  tools: ReadonlyArray<{ name: string; description: string; parameters: unknown }> = [],
): number {
  const input =
    estimateTokens(messages) +
    tools.reduce((n, t) => n + estimateTextTokens(t.name + t.description + JSON.stringify(t.parameters ?? {})), 0);
  const margin = 1024 + Math.ceil(input * 0.25);
  const room = info.contextWindow - input - margin;
  const cap = info.maxOutputTokens || 8192;
  return Math.max(MIN_OUTPUT_TOKENS, Math.min(cap, room));
}
