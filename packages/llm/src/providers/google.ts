// Gemini provider: chat through pi-ai's google-generative-ai adapter (@google/genai underneath),
// embeddings through the Generative Language REST API. Requires GEMINI_API_KEY (or GOOGLE_API_KEY).
import type { ModelCatalog } from "../models/catalog.ts";
import type { ModelRef } from "../types.ts";
import { piBackedStream } from "./pi-provider.ts";
import type { Provider, ProviderStreamRequest } from "./provider.ts";

const BASE = "https://generativelanguage.googleapis.com/v1beta";

export interface GoogleOptions {
  catalog: ModelCatalog;
  apiKey: () => string | undefined;
  fetch?: typeof fetch;
}

export class GoogleProvider implements Provider {
  readonly id = "google";
  private readonly f: typeof fetch;

  constructor(private readonly opts: GoogleOptions) {
    this.f = opts.fetch ?? fetch;
  }

  supports(model: ModelRef): boolean {
    return model.provider === "google";
  }

  async available(): Promise<boolean> {
    return !!this.opts.apiKey();
  }

  async listModels(): Promise<string[]> {
    const key = this.opts.apiKey();
    if (!key) return [];
    try {
      const r = await this.f(`${BASE}/models?pageSize=200`, {
        headers: { "x-goog-api-key": key },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) return [];
      const j = (await r.json()) as {
        models?: Array<{ name: string; supportedGenerationMethods?: string[] }>;
      };
      return (j.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
        .map((m) => m.name.replace(/^models\//, ""));
    } catch {
      return [];
    }
  }

  stream(req: ProviderStreamRequest) {
    return piBackedStream(
      {
        api: "google-generative-ai",
        baseUrl: () => BASE,
        apiKey: this.opts.apiKey,
        catalog: this.opts.catalog,
      },
      req,
    );
  }

  async embed(texts: string[], model: ModelRef, signal?: AbortSignal): Promise<number[][]> {
    const key = this.opts.apiKey();
    if (!key) throw new Error("GEMINI_API_KEY is not set");
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 100) {
      const batch = texts.slice(i, i + 100);
      const r = await this.f(`${BASE}/models/${model.model}:batchEmbedContents`, {
        method: "POST",
        headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({
          requests: batch.map((text) => ({ model: `models/${model.model}`, content: { parts: [{ text }] } })),
        }),
        ...(signal ? { signal } : {}),
      });
      if (!r.ok) throw new Error(`gemini embed ${r.status}: ${await r.text()}`);
      const j = (await r.json()) as { embeddings: Array<{ values: number[] }> };
      out.push(...j.embeddings.map((e) => e.values));
    }
    return out;
  }
}
