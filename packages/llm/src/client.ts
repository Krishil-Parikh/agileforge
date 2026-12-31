// LLMClient (TA §7.2): the one interface every other package uses to reach a model.
// Direct mode (daemon): providers + router + keys. Proxy mode (workers): same interface, requests go to the
// daemon's /llm endpoints, so workers never hold API keys (TA §22 note).
import type { z } from "zod";
import { createKeyStore, type KeyStore } from "./auth/keys.ts";
import { type ActiveEmbedder, Embeddings } from "./embeddings/embed.ts";
import type { ModelCatalog } from "./models/catalog.ts";
import { loadCatalog } from "./models/catalog.user.ts";
import type { FakeProvider } from "./providers/fake.ts";
import { GoogleProvider } from "./providers/google.ts";
import { HmsProvider } from "./providers/hms.ts";
import { OllamaProvider } from "./providers/ollama.ts";
import { OpenRouterProvider } from "./providers/openrouter.ts";
import { ProviderRegistry } from "./providers/provider.ts";
import { type LLMConfig, loadLLMConfig } from "./routing/profiles.ts";
import { type BudgetGuard, Router } from "./routing/router.ts";
import { accumulate } from "./stream/accumulate.ts";
import { parseStructured, repairMessage, withSchema } from "./structured/structured.ts";
import { toWireTools } from "./tools/schema.ts";
import {
  type ChatRequest,
  type EmbedResult,
  LLMRequestError,
  type Message,
  type ModelRef,
  type StreamEvent,
  type Usage,
  type UsageSink,
  type WireChatRequest,
} from "./types.ts";
import { addUsage } from "./usage/cost.ts";
import { estimateTokens } from "./usage/tokens.ts";

export interface LLMClient {
  /** Streaming chat with tools. The harness loop uses this. */
  stream(req: ChatRequest): AsyncIterable<StreamEvent>;
  /** Non-streaming convenience: returns the final assistant message. */
  complete(req: ChatRequest): Promise<{ message: Message; usage: Usage; model: ModelRef }>;
  /** Ask for JSON that matches a zod schema; validates and retries once with the error. */
  structured<S extends z.ZodTypeAny>(
    req: Omit<ChatRequest, "tools">,
    schema: S,
  ): Promise<{ value: z.infer<S>; usage: Usage; model: ModelRef }>;
  /** Embeddings for memory retrieval; `vectors: null` when no embedder exists (never throws for that). */
  embed(texts: string[], opts?: { profile?: "embed"; signal?: AbortSignal }): Promise<EmbedResult>;
  /** Rough token count for context budgeting, before sending. */
  countTokens(messages: Message[], model?: ModelRef): number;
  /** Which embedding tier is active (for doctor / env screen). */
  embedder(): Promise<ActiveEmbedder>;
}

export interface DirectOptions {
  mode?: "direct";
  config?: LLMConfig;
  catalog?: ModelCatalog;
  keys?: KeyStore;
  registry?: ProviderRegistry;
  sink?: UsageSink;
  budget?: BudgetGuard;
  /** Register the fake provider (tests). */
  fake?: FakeProvider;
  repo?: string;
  approveLocalDownload?: (model: string) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  /** Called once per finished call with the exact request and the complete answer (the daemon's call trace). */
  trace?: (t: LLMCallTrace) => void;
}

/** One LLM call as it really happened: every message, tool and parameter sent, and everything that came back. */
export interface LLMCallTrace {
  attribution: ChatRequest["attribution"];
  startedAt: number;
  durationMs: number;
  request: {
    profile?: string;
    model?: { provider: string; model: string };
    messages: unknown[];
    tools?: unknown[];
    maxOutputTokens?: number;
    temperature?: number;
    reasoning?: string;
  };
  response: {
    model?: { provider: string; model: string };
    stopReason?: string;
    text: string;
    reasoning?: string;
    toolCalls: { id: string; name: string; args: unknown }[];
    usage?: Usage;
  };
  error?: string;
}

export interface ProxyOptions {
  mode: "proxy";
  endpoint: string;
  token: string;
  fetch?: typeof fetch;
}

export type CreateLLMOptions = DirectOptions | ProxyOptions;

export function defaultRegistry(catalog: ModelCatalog, keys: KeyStore): ProviderRegistry {
  return new ProviderRegistry()
    .register(new OllamaProvider({ catalog }))
    .register(new GoogleProvider({ catalog, apiKey: () => keys.get("google") }))
    .register(new HmsProvider({ catalog, apiKey: () => keys.get("hms") }))
    .register(new OpenRouterProvider({ catalog, apiKeys: () => keys.all("openrouter") }));
}

export class DirectLLM implements LLMClient {
  readonly router: Router;
  readonly registry: ProviderRegistry;
  readonly catalog: ModelCatalog;
  readonly config: LLMConfig;
  readonly keys: KeyStore;
  readonly embeddings: Embeddings;

  constructor(opts: DirectOptions = {}) {
    this.catalog = opts.catalog ?? loadCatalog();
    this.keys = opts.keys ?? createKeyStore();
    this.config = opts.config ?? loadLLMConfig(opts.repo ? { repo: opts.repo } : {});
    this.registry = opts.registry ?? defaultRegistry(this.catalog, this.keys);
    if (opts.fake) this.registry.replace(opts.fake);
    this.router = new Router({
      registry: this.registry,
      catalog: this.catalog,
      config: this.config,
      ...(opts.sink ? { sink: opts.sink } : {}),
      ...(opts.budget ? { budget: opts.budget } : {}),
      ...(opts.sleep ? { sleep: opts.sleep } : {}),
    });
    this.onTrace = opts.trace;
    this.embeddings = new Embeddings({
      registry: this.registry,
      catalog: this.catalog,
      config: this.config.embed,
      ...(opts.approveLocalDownload ? { approveLocalDownload: opts.approveLocalDownload } : {}),
    });
  }

  /** Set after construction when the trace target depends on the caller (the daemon wires its writers). */
  onTrace: ((t: LLMCallTrace) => void) | undefined;

  stream(req: ChatRequest): AsyncIterable<StreamEvent> {
    const { tools, ...rest } = req;
    return this.streamWire({ ...rest, ...(tools?.length ? { tools: toWireTools(tools) } : {}) });
  }

  /** Same as stream() but takes already-converted wire tools (used by the proxy server). */
  streamWire(req: WireChatRequest & { signal?: AbortSignal }): AsyncIterable<StreamEvent> {
    const src = this.router.stream(req);
    return this.onTrace ? traced(src, req, this.onTrace) : src;
  }

  async complete(req: ChatRequest) {
    const r = await accumulate(this.stream(req));
    return { message: r.message, usage: r.usage, model: r.model };
  }

  async structured<S extends z.ZodTypeAny>(req: Omit<ChatRequest, "tools">, schema: S) {
    return structuredVia(this, req, schema);
  }

  embed(texts: string[], opts: { signal?: AbortSignal } = {}): Promise<EmbedResult> {
    return this.embeddings.embed(texts, opts.signal);
  }

  embedder(): Promise<ActiveEmbedder> {
    return this.embeddings.probe();
  }

  countTokens(messages: Message[]): number {
    return estimateTokens(messages);
  }

  /** Secrets for the redactor. */
  secrets(): string[] {
    return this.keys.secrets();
  }
}

/** Messages as traced: everything kept, except inline binary (images) which is summarised by size. */
function traceMessages(messages: readonly unknown[]): unknown[] {
  return JSON.parse(
    JSON.stringify(messages, (k, v) =>
      (k === "data" || k === "base64") && typeof v === "string" && v.length > 2048 ? `[binary ${v.length} chars]` : v,
    ),
  ) as unknown[];
}

/** Passes every event through untouched and reports the finished call once (also on error or abort). */
async function* traced(
  src: AsyncIterable<StreamEvent>,
  req: WireChatRequest,
  emit: (t: LLMCallTrace) => void,
): AsyncGenerator<StreamEvent> {
  const startedAt = Date.now();
  const response: LLMCallTrace["response"] = { text: "", toolCalls: [] };
  let error: string | undefined;
  try {
    for await (const ev of src) {
      if (ev.type === "text_delta") response.text += ev.text;
      else if (ev.type === "reasoning_delta") response.reasoning = (response.reasoning ?? "") + ev.text;
      else if (ev.type === "tool_call_end") response.toolCalls.push({ id: ev.id, name: ev.name, args: ev.args });
      else if (ev.type === "usage") response.usage = ev.usage;
      else if (ev.type === "done") {
        response.model = ev.model;
        response.stopReason = ev.stopReason;
      } else if (ev.type === "error") error = `${ev.error.kind}: ${ev.error.message}`;
      yield ev;
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    try {
      emit({
        attribution: req.attribution,
        startedAt,
        durationMs: Date.now() - startedAt,
        request: {
          ...(req.profile ? { profile: req.profile } : {}),
          ...(req.model ? { model: req.model } : {}),
          messages: traceMessages(req.messages),
          ...(req.tools?.length ? { tools: req.tools } : {}),
          ...(req.maxOutputTokens !== undefined ? { maxOutputTokens: req.maxOutputTokens } : {}),
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          ...(req.reasoning ? { reasoning: req.reasoning } : {}),
        },
        response,
        ...(error ? { error } : {}),
      });
    } catch {
      /* tracing never breaks a call */
    }
  }
}

async function structuredVia<S extends z.ZodTypeAny>(
  llm: Pick<LLMClient, "complete">,
  req: Omit<ChatRequest, "tools">,
  schema: S,
): Promise<{ value: z.infer<S>; usage: Usage; model: ModelRef }> {
  const messages = withSchema(req.messages, schema);
  const first = await llm.complete({ ...req, messages, temperature: req.temperature ?? 0 });
  const text = textOf(first.message);
  const p1 = parseStructured(text, schema);
  if (p1.ok) return { value: p1.value, usage: first.usage, model: first.model };
  const second = await llm.complete({
    ...req,
    messages: [...messages, ...repairMessage(text, p1.error)],
    temperature: 0,
  });
  const p2 = parseStructured(textOf(second.message), schema);
  if (p2.ok) return { value: p2.value, usage: addUsage(first.usage, second.usage), model: second.model };
  throw new LLMRequestError({
    kind: "bad_request",
    message: `structured output failed validation twice: ${p2.error}`,
    retryable: false,
    provider: second.model.provider,
  });
}

export function textOf(m: Message): string {
  return m.content
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("");
}

/** Proxy mode: identical interface, transport is NDJSON over the daemon's loopback HTTP API. */
export class ProxyLLM implements LLMClient {
  private readonly f: typeof fetch;
  constructor(private readonly o: ProxyOptions) {
    this.f = o.fetch ?? fetch;
  }

  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.o.token}`, "content-type": "application/json" };
  }

  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const { tools, signal, ...rest } = req;
    const wire: WireChatRequest = { ...rest, ...(tools?.length ? { tools: toWireTools(tools) } : {}) };
    let res: Response;
    try {
      res = await this.f(`${this.o.endpoint}/llm/stream`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(wire),
        ...(signal ? { signal } : {}),
        // Local models can take longer than Bun's 5-minute fetch default; the caller's signal governs.
        timeout: false,
      } as RequestInit);
    } catch (e) {
      if (signal?.aborted) {
        yield { type: "done", stopReason: "aborted", model: req.model ?? { provider: "proxy", model: "?" } };
        return;
      }
      yield {
        type: "error",
        error: {
          kind: "network",
          message: `daemon proxy unreachable: ${String(e)}`,
          retryable: true,
          provider: "proxy",
        },
      };
      return;
    }
    if (!res.ok || !res.body) {
      yield {
        type: "error",
        error: {
          kind: res.status === 401 ? "auth" : "unknown",
          message: `proxy HTTP ${res.status}`,
          retryable: res.status >= 500,
          provider: "proxy",
        },
      };
      return;
    }
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) yield JSON.parse(line) as StreamEvent;
      }
    }
  }

  async complete(req: ChatRequest) {
    const r = await accumulate(this.stream(req));
    return { message: r.message, usage: r.usage, model: r.model };
  }

  structured<S extends z.ZodTypeAny>(req: Omit<ChatRequest, "tools">, schema: S) {
    return structuredVia(this, req, schema);
  }

  async embed(texts: string[], opts: { signal?: AbortSignal } = {}): Promise<EmbedResult> {
    const res = await this.f(`${this.o.endpoint}/llm/embed`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ texts }),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) return { vectors: null, model: null, dim: null, tier: "none", reason: `proxy HTTP ${res.status}` };
    return (await res.json()) as EmbedResult;
  }

  async embedder(): Promise<ActiveEmbedder> {
    const res = await this.f(`${this.o.endpoint}/llm/embedder`, { headers: this.headers() });
    return (await res.json()) as ActiveEmbedder;
  }

  countTokens(messages: Message[]): number {
    return estimateTokens(messages);
  }
}

export function createLLM(opts: ProxyOptions): ProxyLLM;
export function createLLM(opts?: DirectOptions): DirectLLM;
export function createLLM(opts: CreateLLMOptions = {}): LLMClient {
  return opts.mode === "proxy" ? new ProxyLLM(opts) : new DirectLLM(opts);
}

/**
 * Daemon side of proxy mode. Mount under `/llm/*` behind the daemon's bearer auth.
 * Returns undefined for paths it does not own.
 */
export async function handleProxyRequest(llm: DirectLLM, req: Request): Promise<Response | undefined> {
  const path = new URL(req.url).pathname;
  if (path.endsWith("/llm/stream") && req.method === "POST") {
    const wire = (await req.json()) as WireChatRequest;
    const ac = new AbortController();
    req.signal.addEventListener("abort", () => ac.abort());
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const ev of llm.streamWire({ ...wire, signal: ac.signal })) {
            controller.enqueue(enc.encode(`${JSON.stringify(ev)}\n`));
          }
        } catch (e) {
          controller.enqueue(
            enc.encode(
              `${JSON.stringify({ type: "error", error: { kind: "unknown", message: String(e), retryable: false, provider: "proxy" } })}\n`,
            ),
          );
        }
        controller.close();
      },
      cancel() {
        ac.abort();
      },
    });
    return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
  }
  if (path.endsWith("/llm/embed") && req.method === "POST") {
    const { texts } = (await req.json()) as { texts: string[] };
    return Response.json(await llm.embed(texts));
  }
  if (path.endsWith("/llm/embedder")) return Response.json(await llm.embedder());
  return undefined;
}
