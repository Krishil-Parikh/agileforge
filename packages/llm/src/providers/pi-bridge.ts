// Bridge between AgileForge's LLM types and the vendored pi-ai (vendor/pi/ai, earendil-works/pi@780bf31fca).
// pi-ai does the provider-specific work (request building, SSE parsing, tool-call streaming, thought signatures,
// cross-provider transcript transforms). We keep our own public interface and convert at this seam, so pieces of
// pi-ai can be replaced one at a time (TA §7.4).
//
// Vendored modules are loaded with non-literal dynamic imports so the TypeScript program for AgileForge does not
// type-check vendored sources under our stricter settings; the shapes we rely on are declared below.
import type { ModelInfo } from "../models/catalog.ts";
import type { Message, ModelRef, WireTool } from "../types.ts";

// ---- the subset of pi-ai types we use ----
export interface PiModel {
  id: string;
  name: string;
  api: string;
  provider: string;
  baseUrl: string;
  input: Array<"text" | "image">;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
  thinkingLevelMap?: Record<string, string | null>;
}
type PiText = { type: "text"; text: string };
type PiImage = { type: "image"; data: string; mimeType: string };
type PiToolCall = {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  thoughtSignature?: string;
  argumentsError?: string;
};
export type PiMessage =
  | { role: "user"; content: Array<PiText | PiImage>; timestamp: number }
  | {
      role: "assistant";
      content: Array<PiText | { type: "thinking"; thinking: string } | PiToolCall>;
      api: string;
      provider: string;
      model: string;
      usage: PiUsage;
      stopReason: string;
      timestamp: number;
    }
  | {
      role: "toolResult";
      toolCallId: string;
      toolName: string;
      content: PiText[];
      isError: boolean;
      timestamp: number;
    };
export interface PiUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: { total: number };
}
export interface PiAssistant {
  content: Array<PiText | { type: "thinking" } | PiToolCall>;
  usage: PiUsage;
  stopReason: string;
  errorMessage?: string;
}
export type PiEvent =
  | { type: "start"; partial: PiAssistant }
  | { type: "text_delta"; delta: string; contentIndex: number; partial: PiAssistant }
  | { type: "thinking_delta"; delta: string; contentIndex: number; partial: PiAssistant }
  | { type: "toolcall_start"; contentIndex: number; partial: PiAssistant }
  | { type: "toolcall_delta"; delta: string; contentIndex: number; partial: PiAssistant }
  | { type: "toolcall_end"; toolCall: PiToolCall; contentIndex: number; partial: PiAssistant }
  | { type: "done"; reason: "stop" | "length" | "toolUse" | "deferred"; message: PiAssistant }
  | { type: "error"; reason: "aborted" | "error"; error: PiAssistant }
  | { type: string; [k: string]: unknown };

export interface PiStreamOptions {
  apiKey?: string;
  signal?: AbortSignal;
  maxTokens?: number;
  temperature?: number;
  sessionId?: string;
  reasoning?: string;
}

type PiStreamFn = (model: PiModel, context: unknown, options: PiStreamOptions) => AsyncIterable<PiEvent>;

const PI_AI = "@earendil-works/pi-ai";
const loaded = new Map<string, Promise<unknown>>();
function load<T>(sub: string): Promise<T> {
  const spec = `${PI_AI}/${sub}`;
  let p = loaded.get(spec);
  if (!p) {
    p = import(spec);
    loaded.set(spec, p);
  }
  return p as Promise<T>;
}

export async function piStream(api: "openai-completions" | "google-generative-ai"): Promise<PiStreamFn> {
  const mod = await load<{ streamSimple: PiStreamFn; stream: PiStreamFn }>(`api/${api}`);
  return mod.streamSimple;
}

export async function piNormalizeContext(ctx: {
  systemPrompt?: string;
  messages: PiMessage[];
  tools?: WireTool[];
}): Promise<unknown> {
  const mod = await load<{ normalizeContext: (c: unknown) => unknown }>("utils/transcript");
  return mod.normalizeContext(ctx);
}

export function toPiModel(info: ModelInfo, api: string, baseUrl: string): PiModel {
  return {
    id: info.id,
    name: info.id,
    api,
    provider: info.provider,
    baseUrl,
    input: info.vision ? ["text", "image"] : ["text"],
    cost: {
      input: info.price.input,
      output: info.price.output,
      cacheRead: info.price.cachedInput,
      cacheWrite: 0,
    },
    reasoning: info.reasoning,
    contextWindow: info.contextWindow,
    maxTokens: info.maxOutputTokens || 8192,
    // null = pi-ai does not ask to switch reasoning off, which such a model rejects.
    ...(info.alwaysReasons ? { thinkingLevelMap: { off: null } } : {}),
  };
}

const ZERO_PI_USAGE: PiUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { total: 0 },
};

/** Our transcript → pi Context. System messages become the system prompt; tool names are recovered for results. */
export function toPiContext(
  messages: Message[],
  model: ModelRef,
  api: string,
): { systemPrompt?: string; messages: PiMessage[] } {
  const system: string[] = [];
  const out: PiMessage[] = [];
  const toolNames = new Map<string, string>();
  const now = Date.now();
  for (const m of messages) {
    if (m.role === "system") {
      for (const p of m.content) if (p.type === "text") system.push(p.text);
      continue;
    }
    if (m.role === "user") {
      const content: Array<PiText | PiImage> = [];
      for (const p of m.content) {
        if (p.type === "text") content.push({ type: "text", text: p.text });
        else if (p.type === "image") content.push({ type: "image", data: p.dataBase64, mimeType: p.mediaType });
      }
      out.push({ role: "user", content, timestamp: now });
      pushToolResults(m, out, toolNames, now);
      continue;
    }
    if (m.role === "assistant") {
      const content: Array<PiText | PiToolCall> = [];
      for (const p of m.content) {
        if (p.type === "text" && p.text) content.push({ type: "text", text: p.text });
        else if (p.type === "tool_call") {
          toolNames.set(p.id, p.name);
          const sig = p.providerMeta?.thoughtSignature;
          content.push({
            type: "toolCall",
            id: p.id,
            name: p.name,
            arguments: (p.args ?? {}) as Record<string, unknown>,
            ...(typeof sig === "string" ? { thoughtSignature: sig } : {}),
          });
        }
      }
      out.push({
        role: "assistant",
        content,
        api,
        provider: model.provider,
        model: model.model,
        usage: ZERO_PI_USAGE,
        stopReason: content.some((c) => c.type === "toolCall") ? "toolUse" : "stop",
        timestamp: now,
      });
      continue;
    }
    pushToolResults(m, out, toolNames, now);
  }
  return { ...(system.length ? { systemPrompt: system.join("\n\n") } : {}), messages: out };
}

function pushToolResults(m: Message, out: PiMessage[], names: Map<string, string>, now: number): void {
  for (const p of m.content) {
    if (p.type !== "tool_result") continue;
    out.push({
      role: "toolResult",
      toolCallId: p.callId,
      toolName: p.toolName ?? names.get(p.callId) ?? "tool",
      content: [{ type: "text", text: p.content }],
      isError: p.isError ?? false,
      timestamp: now,
    });
  }
}
