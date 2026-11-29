// Profile → concrete model with fallback chain, retries, circuit breakers and a budget guard (TA §7.3 flowchart).
import type { ModelCatalog } from "../models/catalog.ts";
import type { ProviderRegistry } from "../providers/provider.ts";
import { Circuits } from "../reliability/circuit.ts";
import { DEFAULT_LIMITS, Limiter } from "../reliability/limiter.ts";
import { backoffMs, DEFAULT_RETRY, MAX_WAIT_MS, type RetryPolicy, shouldRetry } from "../reliability/retry.ts";
import type { ChatRequest, LLMError, ModelRef, Profile, StreamEvent, UsageSink, WireTool } from "../types.ts";
import { handoff } from "./handoff.ts";
import { AUTO, type LLMConfig, OLLAMA_AUTO_PREFERENCE } from "./profiles.ts";

export type BudgetDecision = { ok: true } | { ok: false; scope: string; spentUsd: number; budgetUsd: number };

/** Injected by the daemon, which knows spend per project/sprint/agent. */
export interface BudgetGuard {
  check(req: { attribution: ChatRequest["attribution"]; profile?: Profile }): BudgetDecision;
}

export interface RouterDeps {
  registry: ProviderRegistry;
  catalog: ModelCatalog;
  config: LLMConfig;
  sink?: UsageSink;
  budget?: BudgetGuard;
  retry?: RetryPolicy;
  sleep?: (ms: number) => Promise<void>;
}

export interface RoutedRequest extends Omit<ChatRequest, "tools"> {
  tools?: WireTool[];
}

export class Router {
  readonly circuits = new Circuits();
  private limiters = new Map<string, Limiter>();
  private autoCache: { at: number; models: string[] } | null = null;

  constructor(private readonly d: RouterDeps) {}

  private limiter(provider: string): Limiter {
    let l = this.limiters.get(provider);
    if (!l) {
      l = new Limiter(DEFAULT_LIMITS[provider] ?? { concurrency: 4, rpm: 600 });
      this.limiters.set(provider, l);
    }
    return l;
  }

  /** Installed Ollama chat models, cached 30 s. */
  private async ollamaModels(): Promise<string[]> {
    if (this.autoCache && Date.now() - this.autoCache.at < 30_000) return this.autoCache.models;
    const p = this.d.registry.get("ollama");
    const models = (await (p?.listToolModels ?? p?.listModels)?.call(p)) ?? [];
    this.autoCache = { at: Date.now(), models };
    return models;
  }

  async resolveAuto(ref: ModelRef): Promise<ModelRef | null> {
    if (ref.model !== AUTO) return ref;
    if (ref.provider !== "ollama") return null;
    const models = await this.ollamaModels();
    for (const re of OLLAMA_AUTO_PREFERENCE) {
      const hit = models.find((m) => re.test(m) && !/tinyllama|:1b|:0\.5b/i.test(m));
      if (hit) return { provider: "ollama", model: hit };
    }
    return models[0] ? { provider: "ollama", model: models[0] } : null;
  }

  /** The ordered, de-duplicated list of models to try for a request. Unavailable providers are skipped. */
  async chain(req: Pick<ChatRequest, "profile" | "model">): Promise<ModelRef[]> {
    const raw: ModelRef[] = [];
    if (req.model) raw.push(req.model);
    else {
      const cfg = this.d.config.profiles[req.profile ?? "dev"];
      if (!cfg) throw new Error(`profile "${req.profile}" is not configured in llm.yaml`);
      raw.push(cfg.primary, ...cfg.fallbacks);
    }
    const out: ModelRef[] = [];
    const seen = new Set<string>();
    for (const r of raw) {
      const p = this.d.registry.get(r.provider);
      if (!p || !(await p.available())) continue;
      const resolved = await this.resolveAuto(r);
      if (!resolved) continue;
      const key = `${resolved.provider}/${resolved.model}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(resolved);
      }
    }
    return out;
  }

  async *stream(req: RoutedRequest): AsyncGenerator<StreamEvent> {
    const profile = req.profile;
    const budget = this.d.budget?.check({ attribution: req.attribution, ...(profile ? { profile } : {}) });
    if (budget && !budget.ok) {
      yield {
        type: "error",
        error: {
          kind: "budget_exceeded",
          message: `budget ${budget.scope} exceeded: $${budget.spentUsd.toFixed(2)} of $${budget.budgetUsd.toFixed(2)}`,
          retryable: false,
          provider: "router",
        },
      };
      return;
    }
    const chain = await this.chain(req);
    if (!chain.length) {
      yield {
        type: "error",
        error: {
          kind: "unavailable",
          message: `no available model for ${req.model ? `${req.model.provider}/${req.model.model}` : `profile "${profile ?? "dev"}"`} (is Ollama running / GEMINI_API_KEY set?)`,
          retryable: false,
          provider: "router",
        },
      };
      return;
    }
    const reasoning = req.reasoning ?? (profile ? this.d.config.profiles[profile]?.reasoning : undefined);
    const sleep = this.d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    let lastError: LLMError | undefined;
    let prev: ModelRef | undefined;
    for (const model of chain) {
      const circuit = this.circuits.for(`${model.provider}/${model.model}`);
      if (!circuit.allow()) continue;
      if (prev && profile) {
        this.d.sink?.fallback?.({
          attribution: req.attribution,
          profile,
          from: prev,
          to: model,
          reason: lastError?.message ?? "circuit open",
        });
      }
      const provider = this.d.registry.require(model.provider);
      const messages = handoff(req.messages, prev, model);
      for (let attempt = 0; ; attempt++) {
        const release = await this.limiter(model.provider).acquire(req.signal);
        let emitted = false;
        let failure: LLMError | undefined;
        try {
          for await (const ev of provider.stream({
            messages,
            ...(req.tools ? { tools: req.tools as never } : {}),
            ...(req.maxOutputTokens ? { maxOutputTokens: req.maxOutputTokens } : {}),
            ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            ...(reasoning ? { reasoning } : {}),
            ...(req.signal ? { signal: req.signal } : {}),
            attribution: req.attribution,
            model,
          })) {
            if (ev.type === "error") {
              failure = ev.error;
              break;
            }
            if (ev.type === "usage") {
              this.d.sink?.usage?.({
                attribution: req.attribution,
                ...(profile ? { profile } : {}),
                model,
                usage: ev.usage,
              });
            }
            // Reasoning is only shown and logged, never acted on, so a failure after reasoning alone is still
            // retried. Live run (100milionseek): the connection reset minutes into a reasoning stream and failed
            // whole lifecycle phases (sprint_planning, docs_draft) that one retry would have saved.
            if (ev.type !== "usage" && ev.type !== "done" && ev.type !== "reasoning_delta") emitted = true;
            yield ev;
            if (ev.type === "done") {
              circuit.success();
              return;
            }
          }
        } finally {
          release();
        }
        if (!failure) return;
        this.d.sink?.error?.({ attribution: req.attribution, model, error: failure });
        lastError = failure;
        // Mid-stream failure: the caller already saw partial output, so we cannot retry transparently.
        if (emitted) {
          yield { type: "error", error: failure };
          return;
        }
        if (failure.kind === "auth" || failure.kind === "unavailable") {
          circuit.trip();
          break;
        }
        // A long provider-stated wait (daily quota: "retry in 8h49m") parks the model for that long, so later calls
        // go straight to the fallback instead of spending a request on a known 429 (live run, gemini-3.8-flash).
        if (
          failure.kind === "rate_limited" &&
          failure.retryAfter !== undefined &&
          failure.retryAfter * 1000 > MAX_WAIT_MS
        ) {
          circuit.trip(failure.retryAfter * 1000);
          break;
        }
        if (!shouldRetry(failure, attempt, this.d.retry ?? DEFAULT_RETRY)) {
          circuit.failure();
          if (!failure.retryable) circuit.failure();
          break;
        }
        await sleep(backoffMs(attempt, failure, this.d.retry ?? DEFAULT_RETRY));
      }
      prev = model;
    }
    yield {
      type: "error",
      error: lastError
        ? { ...lastError, message: `all models failed; last: ${lastError.message}` }
        : { kind: "unavailable", message: "all circuits open", retryable: true, provider: "router" },
    };
  }
}
