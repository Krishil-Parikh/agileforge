// Ollama provider: chat through pi-ai's OpenAI-compatible adapter (Ollama serves /v1), embeddings and
// model discovery through Ollama's native API. Local models cost $0.
import { isEmbeddingModelName, type ModelCatalog, ollamaModelInfo } from "../models/catalog.ts";
import type { ModelRef } from "../types.ts";
import { piBackedStream } from "./pi-provider.ts";
import type { Provider, ProviderStreamRequest } from "./provider.ts";
import { recoverTextToolCalls } from "./text-tool-calls.ts";

interface TagModel {
  name: string;
  details?: { family?: string; families?: string[] | null };
}

const EMBED_FAMILIES = new Set(["nomic-bert", "bert", "xlm-roberta", "gemma-embedding", "jina-bert-v2"]);

export interface OllamaOptions {
  host?: string;
  catalog: ModelCatalog;
  fetch?: typeof fetch;
}

export class OllamaProvider implements Provider {
  readonly id = "ollama";
  private ctxCache = new Map<string, number>();
  private capCache = new Map<string, string[] | null>();
  private readonly host: string;
  private readonly f: typeof fetch;

  constructor(private readonly opts: OllamaOptions) {
    this.host = (opts.host ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434").replace(/\/$/, "");
    if (!/^https?:\/\//.test(this.host)) this.host = `http://${this.host}`;
    this.f = opts.fetch ?? fetch;
  }

  supports(model: ModelRef): boolean {
    return model.provider === "ollama";
  }

  async available(): Promise<boolean> {
    return (await this.tags()) !== null;
  }

  async tags(): Promise<TagModel[] | null> {
    try {
      const r = await this.f(`${this.host}/api/tags`, { signal: AbortSignal.timeout(2500) });
      if (!r.ok) return null;
      return ((await r.json()) as { models: TagModel[] }).models ?? [];
    } catch {
      return null;
    }
  }

  static isEmbedding(m: TagModel): boolean {
    const fams = [m.details?.family, ...(m.details?.families ?? [])];
    return isEmbeddingModelName(m.name) || fams.some((f) => !!f && EMBED_FAMILIES.has(f));
  }

  async listModels(): Promise<string[]> {
    return (await this.tags())?.filter((m) => !OllamaProvider.isEmbedding(m)).map((m) => m.name) ?? [];
  }

  /**
   * Chat models that can call tools. Every agent turn sends tools, and Ollama rejects a tools request to a model
   * without them ("does not support tools": deepseek-coder, codellama, ...). Unknown capabilities (an old Ollama
   * that does not report them) count as capable.
   */
  async listToolModels(): Promise<string[]> {
    const out: string[] = [];
    for (const m of await this.listModels()) if ((await this.capabilities(m))?.includes("tools") ?? true) out.push(m);
    return out;
  }

  /** `capabilities` from /api/show (e.g. ["completion","tools","thinking"]), cached; null when not reported. */
  async capabilities(model: string): Promise<string[] | null> {
    if (this.capCache.has(model)) return this.capCache.get(model)!;
    let caps: string[] | null = null;
    try {
      const r = await this.f(`${this.host}/api/show`, {
        method: "POST",
        body: JSON.stringify({ model }),
        signal: AbortSignal.timeout(3000),
      });
      if (r.ok) caps = ((await r.json()) as { capabilities?: string[] }).capabilities ?? null;
    } catch {}
    this.capCache.set(model, caps);
    return caps;
  }

  async listEmbeddingModels(): Promise<string[]> {
    return (await this.tags())?.filter((m) => OllamaProvider.isEmbedding(m)).map((m) => m.name) ?? [];
  }

  /** Context length from /api/show (model_info.*.context_length), cached. */
  private async contextWindow(model: string): Promise<number> {
    const hit = this.ctxCache.get(model);
    if (hit) return hit;
    let n = 32_768;
    try {
      const r = await this.f(`${this.host}/api/show`, {
        method: "POST",
        body: JSON.stringify({ model }),
        signal: AbortSignal.timeout(3000),
      });
      if (r.ok) {
        const j = (await r.json()) as { model_info?: Record<string, unknown>; parameters?: string };
        const fromParams = Number(/num_ctx\s+(\d+)/.exec(j.parameters ?? "")?.[1] ?? 0);
        const fromInfo = Number(
          Object.entries(j.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1] ?? 0,
        );
        // model_info is the model's maximum; without num_ctx the server runs OLLAMA_CONTEXT_LENGTH (default 4096)
        // and truncates silently. Budget for what the server really does so compaction keeps prompts inside it.
        const server = Number(process.env.OLLAMA_CONTEXT_LENGTH ?? 0) || 4096;
        n = fromParams || Math.min(fromInfo || server, server);
      }
    } catch {}
    this.ctxCache.set(model, n);
    return n;
  }

  stream(req: ProviderStreamRequest) {
    const offered = ((req.tools ?? []) as unknown as Array<{ name: string }>).map((t) => t.name);
    return recoverTextToolCalls(this.piStream(req), offered);
  }

  private piStream(req: ProviderStreamRequest) {
    return piBackedStream(
      {
        api: "openai-completions",
        baseUrl: () => `${this.host}/v1`,
        apiKey: () => "ollama",
        catalog: this.opts.catalog,
        modelInfo: async (id) =>
          this.opts.catalog.list("ollama").find((m) => m.id === id) ??
          ollamaModelInfo(id, await this.contextWindow(id)),
      },
      req,
    );
  }

  async embed(texts: string[], model: ModelRef, signal?: AbortSignal): Promise<number[][]> {
    const r = await this.f(`${this.host}/api/embed`, {
      method: "POST",
      body: JSON.stringify({ model: model.model, input: texts, truncate: true }),
      ...(signal ? { signal } : {}),
    });
    if (!r.ok) throw new Error(`ollama embed ${r.status}: ${await r.text()}`);
    const j = (await r.json()) as { embeddings: number[][] };
    return j.embeddings;
  }
}
