// 100milionseek ("hms"): a free OpenAI-compatible endpoint serving one DeepSeek model (deepseek-v4.1-flash-free,
// 198K context, 64K output, tools, streamed reasoning_content). Chat goes through pi-ai's openai-completions adapter
// with pi-ai's own DeepSeek compat settings (vendor/pi/ai/src/api/openai-completions.ts detectCompat: isDeepSeek),
// which pi only auto-detects for deepseek.com — this host needs them passed explicitly. Key: HMS_API_KEY.
// Limits (docs, 2026-11-29): a daily token allowance per account (429 daily_quota_exceeded, resets 00:00 UTC) and
// at most 5 requests in flight (429 session_limit_reached).
import type { ModelCatalog } from "../models/catalog.ts";
import type { ModelRef } from "../types.ts";
import { piBackedStream } from "./pi-provider.ts";
import type { Provider, ProviderStreamRequest } from "./provider.ts";

export const HMS_BASE = "https://100milionseek.top/v1";

/** pi-ai compat overrides: the values detectCompat() picks for DeepSeek's own API. */
export const HMS_COMPAT = {
  supportsStore: false,
  supportsDeveloperRole: false,
  maxTokensField: "max_tokens",
  thinkingFormat: "deepseek",
  requiresReasoningContentOnAssistantMessages: true,
} as const;

export interface HmsOptions {
  catalog: ModelCatalog;
  apiKey: () => string | undefined;
  baseUrl?: string;
  fetch?: typeof fetch;
}

export class HmsProvider implements Provider {
  readonly id = "hms";
  private readonly f: typeof fetch;
  private readonly base: string;

  constructor(private readonly opts: HmsOptions) {
    this.f = opts.fetch ?? fetch;
    this.base = (opts.baseUrl ?? process.env.HMS_BASE_URL ?? HMS_BASE).replace(/\/$/, "");
  }

  supports(model: ModelRef): boolean {
    return model.provider === "hms";
  }

  async available(): Promise<boolean> {
    return !!this.opts.apiKey();
  }

  /** Chat models from GET /v1/models (the JEV judge model lives on another endpoint and is left out). */
  async listModels(): Promise<string[]> {
    const key = this.opts.apiKey();
    if (!key) return [];
    try {
      const r = await this.f(`${this.base}/models`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) return [];
      const j = (await r.json()) as { data?: Array<{ id: string; endpoint?: string }> };
      return (j.data ?? []).filter((m) => !m.endpoint || m.endpoint === "/v1/chat/completions").map((m) => m.id);
    } catch {
      return [];
    }
  }

  async listToolModels(): Promise<string[]> {
    return this.listModels();
  }

  stream(req: ProviderStreamRequest) {
    return piBackedStream(
      {
        api: "openai-completions",
        baseUrl: () => this.base,
        apiKey: this.opts.apiKey,
        catalog: this.opts.catalog,
        compat: HMS_COMPAT,
      },
      // max_tokens comes from the shared output budget (usage/output-budget.ts): the model always reasons (it
      // ignores `thinking: {type: "disabled"}`), and reasoning counts against max_tokens.
      req,
    );
  }
}
