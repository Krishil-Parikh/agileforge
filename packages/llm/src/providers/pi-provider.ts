// Shared streaming path for providers backed by vendored pi-ai adapters.
import type { ModelCatalog } from "../models/catalog.ts";
import { classifyError } from "../reliability/classify.ts";
import { normalizePi } from "../stream/normalize.ts";
import type { StreamEvent } from "../types.ts";
import { costOf } from "../usage/cost.ts";
import { outputBudget } from "../usage/output-budget.ts";
import { piNormalizeContext, piStream, toPiContext, toPiModel } from "./pi-bridge.ts";
import type { ProviderStreamRequest } from "./provider.ts";

export interface PiBackedConfig {
  api: "openai-completions" | "google-generative-ai";
  baseUrl: () => string;
  apiKey: () => string | undefined;
  catalog: ModelCatalog;
  /** pi-ai compat overrides for OpenAI-compatible hosts pi does not auto-detect (merged over detectCompat). */
  compat?: Record<string, unknown>;
  /** Use the cost the provider reports for the request instead of catalog prices (OpenRouter). */
  reportedCost?: boolean;
  /** Optional adjustment of model info (e.g. discovered Ollama context window). */
  modelInfo?: (id: string) => Promise<ReturnType<ModelCatalog["get"]>>;
}

export async function* piBackedStream(cfg: PiBackedConfig, req: ProviderStreamRequest): AsyncGenerator<StreamEvent> {
  const ref = req.model;
  try {
    const info = (await cfg.modelInfo?.(ref.model)) ?? cfg.catalog.get(ref);
    if (!info) {
      yield {
        type: "error",
        error: {
          kind: "bad_request",
          message: `unknown model ${ref.provider}/${ref.model}`,
          retryable: false,
          provider: ref.provider,
        },
      };
      return;
    }
    const model = { ...toPiModel(info, cfg.api, cfg.baseUrl()), ...(cfg.compat ? { compat: cfg.compat } : {}) };
    const { systemPrompt, messages } = toPiContext(req.messages, ref, cfg.api);
    const tools = (req.tools ?? []) as unknown as Array<{
      name: string;
      description: string;
      parameters: Record<string, unknown>;
    }>;
    const context = await piNormalizeContext({
      ...(systemPrompt ? { systemPrompt } : {}),
      messages,
      ...(tools.length ? { tools } : {}),
    });
    const stream = await piStream(cfg.api);
    const events = stream(model, context, {
      apiKey: cfg.apiKey(),
      ...(req.signal ? { signal: req.signal } : {}),
      // Every pi-backed provider gets the room its own model has left (usage/output-budget.ts).
      maxTokens: outputBudget(info, req.messages, tools),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.reasoning && req.reasoning !== "off" && info.reasoning
        ? { reasoning: req.reasoning }
        : thinkingOffAsLowest(cfg.api, ref.model, info.reasoning)),
      sessionId: `${req.attribution.projectId}:${req.attribution.agentId}`,
    });
    yield* normalizePi(events, {
      model: ref,
      usage: (u) => {
        const base = {
          inputTokens: u.input + u.cacheRead,
          cachedInputTokens: u.cacheRead,
          outputTokens: u.output,
        };
        return { ...base, costUsd: cfg.reportedCost ? u.cost.total : costOf(cfg.catalog, ref, base) };
      },
    });
  } catch (e) {
    yield { type: "error", error: classifyError(ref.provider, e) };
  }
}

/**
 * Gemini 3+ models take `thinkingLevel`, not a token budget. With no reasoning requested pi-ai's adapter sends its
 * "disabled" config, which for some of them (e.g. gemini-3.5-flash-lite) is `thinkingBudget: 0` — rejected with
 * 400 INVALID_ARGUMENT. "minimal" is not universal either (gemini-3.8-flash: "Thinking level MINIMAL is not supported
 * for this model"), so thinking-off asks for "low", the lowest level every Gemini 3+ thinking model accepts.
 * Found on live runs; budget-based models (Gemini 2.5) keep pi-ai's behaviour.
 */
export function thinkingOffAsLowest(api: string, model: string, reasoning: boolean | undefined): { reasoning?: "low" } {
  return api === "google-generative-ai" && reasoning && /^gemini-(?:[3-9]|\d{2,})/.test(model)
    ? { reasoning: "low" }
    : {};
}
