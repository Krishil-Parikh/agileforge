// OpenRouter: one OpenAI-compatible endpoint for many hosted models. Chat goes through pi-ai's openai-completions
// adapter, which recognises OpenRouter by provider id. Keys: OPENROUTER_API_KEY=key_1,key_2,… in `.env`.
// A key that is rate limited, out of credits or refused is rested and the same request goes out on the next key; the
// router only hears about it when no key is left (then it waits or uses the fallback model).
import { KeyRing } from "../auth/key-ring.ts";
import type { ModelCatalog, ModelInfo } from "../models/catalog.ts";
import type { LLMError, ModelRef, StreamEvent } from "../types.ts";
import { keyVerdict } from "./openrouter-limits.ts";
import { OpenRouterModels } from "./openrouter-models.ts";
import { piBackedStream } from "./pi-provider.ts";
import type { Provider, ProviderStreamRequest } from "./provider.ts";

export const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
export const OPENROUTER_DEFAULT_MODEL = "qwen/qwen3.8-27b";

export interface OpenRouterOptions {
  catalog: ModelCatalog;
  apiKeys: () => string[];
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

export class OpenRouterProvider implements Provider {
  readonly id = "openrouter";
  readonly ring: KeyRing;
  private readonly base: string;
  private readonly models: OpenRouterModels;

  constructor(private readonly opts: OpenRouterOptions) {
    this.base = (opts.baseUrl ?? OPENROUTER_BASE).replace(/\/$/, "");
    this.ring = new KeyRing(opts.apiKeys, opts.now);
    this.models = new OpenRouterModels(this.base, opts.catalog, opts.fetch);
  }

  supports(model: ModelRef): boolean {
    return model.provider === "openrouter";
  }

  async available(): Promise<boolean> {
    return this.ring.size > 0;
  }

  /** Models that can call tools; without a key nothing can be served. */
  async listModels(): Promise<string[]> {
    return this.ring.size ? this.models.list() : [];
  }

  modelInfo(id: string): Promise<ModelInfo | undefined> {
    return this.models.info(id);
  }

  async *stream(req: ProviderStreamRequest): AsyncGenerator<StreamEvent> {
    const model = req.model.model;
    const session = `${req.attribution.projectId}:${req.attribution.agentId}`;
    const tried = new Set<string>();
    for (;;) {
      const key = this.ring.pick(model, session, tried);
      if (!key) {
        yield { type: "error", error: this.noKeyLeft(model) };
        return;
      }
      tried.add(key);
      let started = false;
      let limited = false;
      for await (const ev of this.streamWith(key, req)) {
        if (ev.type === "error" && !started) {
          const v = keyVerdict(ev.error.message, this.opts.now?.());
          if (v) {
            this.ring.block(key, v.everyModel ? null : model, v.forMs, v.reason);
            limited = true;
            break;
          }
        }
        // A refused request reports zero usage before its error; that alone does not commit us to this key.
        if (ev.type !== "usage") started = true;
        else if (!started && ev.usage.inputTokens + ev.usage.outputTokens === 0) continue;
        yield ev;
      }
      if (!limited) return;
    }
  }

  private streamWith(key: string, req: ProviderStreamRequest) {
    return piBackedStream(
      {
        api: "openai-completions",
        baseUrl: () => this.base,
        apiKey: () => key,
        catalog: this.opts.catalog,
        modelInfo: (id) => this.models.info(id),
        // The response states what was charged; providers behind one model differ in price.
        reportedCost: true,
      },
      req,
    );
  }

  private noKeyLeft(model: string): LLMError {
    const reasons = this.opts.apiKeys().map((k) => this.ring.blockOf(k, model)?.reason);
    const count = this.ring.size === 1 ? "The OpenRouter key" : `All ${this.ring.size} OpenRouter keys`;
    if (reasons.includes("rate_limited")) {
      const retryAfter = Math.ceil(this.ring.waitMs(model) / 1000);
      return {
        kind: "rate_limited",
        message: `${count} cannot serve ${model} right now (rate limited); next one is free in ${retryAfter}s`,
        retryable: true,
        retryAfter,
        provider: this.id,
      };
    }
    const why = reasons.includes("no_credits")
      ? "no credits left: add some at https://openrouter.ai/settings/credits or use a :free model"
      : "OpenRouter refused the key: check OPENROUTER_API_KEY in .env";
    return {
      kind: "unavailable",
      message: `${count} cannot serve ${model}: ${why}`,
      retryable: false,
      provider: this.id,
    };
  }
}
