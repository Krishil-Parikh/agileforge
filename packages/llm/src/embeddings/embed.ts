// Embedding fallback chain (docs/plan/phase-02-llm.md): Ollama embed model → Gemini → local ONNX → none.
// embed() never throws because an embedder is missing; it returns { vectors: null } and callers degrade to
// keyword + graph retrieval (degraded mode `no_embeddings`).
import type { ModelCatalog } from "../models/catalog.ts";
import type { ProviderRegistry } from "../providers/provider.ts";
import type { EmbedConfig } from "../routing/profiles.ts";
import { AUTO } from "../routing/profiles.ts";
import type { EmbedResult, EmbedTier, ModelRef } from "../types.ts";
import { LocalEmbedder, localModelCached, localPackageInstalled } from "./local.ts";

export interface ActiveEmbedder {
  tier: EmbedTier;
  model: ModelRef | null;
  reason?: string;
}

const PREFERRED_OLLAMA_EMBED = [/nomic-embed/i, /mxbai-embed/i, /bge-m3/i, /snowflake-arctic-embed/i, /minilm/i, /.*/];

export interface EmbeddingDeps {
  registry: ProviderRegistry;
  catalog: ModelCatalog;
  config: EmbedConfig | undefined;
  /** Asked before the local model is downloaded for the first time; default: never download. */
  approveLocalDownload?: (model: string) => Promise<boolean>;
}

export class Embeddings {
  private active: ActiveEmbedder | null = null;
  private local = new Map<string, LocalEmbedder>();

  constructor(private readonly d: EmbeddingDeps) {}

  /** Re-probe on next use (after `/env check`, or when the user installs a model). */
  reset(): void {
    this.active = null;
  }

  private chain(): ModelRef[] {
    const c = this.d.config;
    if (!c) return [{ provider: "ollama", model: AUTO }];
    return [c.primary, ...c.fallbacks];
  }

  async probe(): Promise<ActiveEmbedder> {
    if (this.active) return this.active;
    const reasons: string[] = [];
    for (const ref of this.chain()) {
      if (ref.provider === "local") {
        if (!(await localPackageInstalled())) {
          reasons.push("local: @huggingface/transformers not installed");
          continue;
        }
        if (!localModelCached(ref.model) && !(await this.d.approveLocalDownload?.(ref.model))) {
          reasons.push(`local: ${ref.model} not downloaded (needs approval)`);
          continue;
        }
        this.active = { tier: "local", model: ref };
        return this.active;
      }
      const p = this.d.registry.get(ref.provider);
      if (!p?.embed || !(await p.available())) {
        reasons.push(`${ref.provider}: not available`);
        continue;
      }
      if (ref.provider === "ollama") {
        const models = await (p as { listEmbeddingModels?: () => Promise<string[]> }).listEmbeddingModels?.();
        const pick =
          ref.model === AUTO
            ? PREFERRED_OLLAMA_EMBED.map((re) => models?.find((m) => re.test(m))).find(Boolean)
            : models?.find((m) => m === ref.model || m === `${ref.model}:latest`);
        if (!pick) {
          reasons.push("ollama: no embedding model installed");
          continue;
        }
        this.active = { tier: "ollama", model: { provider: "ollama", model: pick } };
        return this.active;
      }
      this.active = { tier: ref.provider as EmbedTier, model: ref };
      return this.active;
    }
    this.active = { tier: "none", model: null, reason: reasons.join("; ") || "no embedder configured" };
    return this.active;
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<EmbedResult> {
    if (!texts.length) {
      const a = await this.probe();
      return { vectors: [], model: a.model?.model ?? null, dim: null, tier: a.tier };
    }
    // Walk the chain: if the active tier fails at runtime, demote it and try the next one.
    for (let guard = 0; guard < 4; guard++) {
      const a = await this.probe();
      if (a.tier === "none" || !a.model) {
        return { vectors: null, model: null, dim: null, tier: "none", reason: a.reason ?? "no embedder" };
      }
      try {
        const vectors = await this.run(a, texts, signal);
        return {
          vectors,
          model: `${a.model.provider}/${a.model.model}`,
          dim: vectors[0]?.length ?? null,
          tier: a.tier,
        };
      } catch (e) {
        const failed = a.model;
        const rest = this.chain().filter((r) => !(r.provider === failed.provider));
        this.d.config = this.d.config
          ? { ...this.d.config, primary: rest[0] ?? failed, fallbacks: rest.slice(1) }
          : undefined;
        this.active = null;
        if (!rest.length) {
          return {
            vectors: null,
            model: null,
            dim: null,
            tier: "none",
            reason: `embedder failed: ${String(e)}`,
          };
        }
      }
    }
    return { vectors: null, model: null, dim: null, tier: "none", reason: "embedders exhausted" };
  }

  private async run(a: ActiveEmbedder, texts: string[], signal?: AbortSignal): Promise<number[][]> {
    const ref = a.model!;
    if (a.tier === "local") {
      let le = this.local.get(ref.model);
      if (!le) {
        le = new LocalEmbedder(ref.model);
        this.local.set(ref.model, le);
      }
      return le.embed(texts);
    }
    return this.d.registry.require(ref.provider).embed!(texts, ref, signal);
  }
}
