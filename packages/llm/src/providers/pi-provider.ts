// Shared streaming path for providers backed by vendored pi-ai adapters.
import type { ModelCatalog } from "../models/catalog.ts";
import { classifyError } from "../reliability/classify.ts";
import { normalizePi } from "../stream/normalize.ts";
import type { StreamEvent } from "../types.ts";
import { costOf } from "../usage/cost.ts";
import { piNormalizeContext, piStream, toPiContext, toPiModel } from "./pi-bridge.ts";
import type { ProviderStreamRequest } from "./provider.ts";

export interface PiBackedConfig {
  api: "openai-completions" | "google-generative-ai";
  baseUrl: () => string;
  apiKey: () => string | undefined;
  catalog: ModelCatalog;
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
    const model = toPiModel(info, cfg.api, cfg.baseUrl());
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
      ...(req.maxOutputTokens ? { maxTokens: req.maxOutputTokens } : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.reasoning && req.reasoning !== "off" && info.reasoning ? { reasoning: req.reasoning } : {}),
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
        return { ...base, costUsd: costOf(cfg.catalog, ref, base) };
      },
    });
  } catch (e) {
    yield { type: "error", error: classifyError(ref.provider, e) };
  }
}
