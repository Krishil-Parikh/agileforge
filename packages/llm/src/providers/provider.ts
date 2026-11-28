// "A model adapter is a plugin": one file per provider, registered at startup.
// Pattern from deepseek-ai/deepseek-harness@2e39e70496:packages/llm/llm-deepseek/src/index.ts
// (vendor/deepseek-harness/…): providers register themselves into a registry; nothing is hard-wired.
import type { ChatRequest, ModelRef, StreamEvent } from "../types.ts";

export interface ProviderStreamRequest extends Omit<ChatRequest, "model" | "profile"> {
  model: ModelRef;
}

export interface Provider {
  readonly id: string;
  /** True if this provider can serve the model (used by the router). */
  supports(model: ModelRef): boolean;
  /** Whether the provider is configured/reachable right now (key present, server up). */
  available(): Promise<boolean>;
  /** Raw provider stream, already normalised to StreamEvent. Must not throw: errors become `error` events. */
  stream(req: ProviderStreamRequest): AsyncIterable<StreamEvent>;
  embed?(texts: string[], model: ModelRef, signal?: AbortSignal): Promise<number[][]>;
  /** Model ids this provider can currently serve (for `auto` resolution and doctor). */
  listModels?(): Promise<string[]>;
  /** The subset of listModels() that can call tools (agents always need tools). */
  listToolModels?(): Promise<string[]>;
}

export class ProviderRegistry {
  private providers = new Map<string, Provider>();

  register(p: Provider): this {
    if (this.providers.has(p.id)) throw new Error(`provider ${p.id} already registered`);
    this.providers.set(p.id, p);
    return this;
  }

  replace(p: Provider): this {
    this.providers.set(p.id, p);
    return this;
  }

  get(id: string): Provider | undefined {
    return this.providers.get(id);
  }

  require(id: string): Provider {
    const p = this.providers.get(id);
    if (!p) throw new Error(`no provider registered for "${id}"`);
    return p;
  }

  list(): Provider[] {
    return [...this.providers.values()];
  }
}
