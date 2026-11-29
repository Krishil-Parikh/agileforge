// Public types for @agileforge/llm (TA §7.2). Everything that talks to a model lives in this package.
import type { z } from "zod";

export type Role = "system" | "user" | "assistant" | "tool";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; dataBase64: string }
  | {
      type: "tool_call";
      id: string;
      name: string;
      args: unknown;
      /** Opaque provider data that must round-trip (e.g. Gemini thought signatures). */
      providerMeta?: Record<string, unknown>;
    }
  | { type: "tool_result"; callId: string; content: string; isError?: boolean; toolName?: string };

export interface Message {
  role: Role;
  content: ContentPart[];
  /** Marks a stable prefix boundary for prompt caching. */
  cacheBreakpoint?: boolean;
}

export interface ToolSpec<A extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  args: A;
}

/** Named intent, resolved to a concrete model by the router. */
export type Profile = "dev" | "architect" | "judge" | "advisor" | "cheap" | "utility";
export const PROFILES: readonly Profile[] = ["dev", "architect", "judge", "advisor", "cheap", "utility"];

export interface ModelRef {
  provider: string; // "ollama" | "google" | "hms" | "fake" | "local"
  model: string;
}

export interface Usage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export type StopReason = "end" | "tool_use" | "max_tokens" | "aborted";

export type StreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "tool_call_start"; id: string; name: string }
  | { type: "tool_call_delta"; id: string; argsJsonDelta: string }
  | {
      type: "tool_call_end";
      id: string;
      name: string;
      args: unknown;
      providerMeta?: Record<string, unknown>;
    }
  | { type: "usage"; usage: Usage }
  | { type: "done"; stopReason: StopReason; model: ModelRef }
  | { type: "error"; error: LLMError };

export type LLMErrorKind =
  | "rate_limited"
  | "overloaded"
  | "auth"
  | "context_overflow"
  | "bad_request"
  | "network"
  | "budget_exceeded"
  | "unavailable"
  | "unknown";

export interface LLMError {
  kind: LLMErrorKind;
  message: string;
  retryable: boolean;
  provider: string;
  /** Seconds, when the provider said so. */
  retryAfter?: number;
}

export interface Attribution {
  projectId: string;
  agentId: string;
  taskId?: string;
  purpose: string;
}

export interface ChatRequest {
  /** Either a profile (preferred) or an explicit model. */
  profile?: Profile;
  model?: ModelRef;
  messages: Message[];
  tools?: ToolSpec[];
  maxOutputTokens?: number;
  temperature?: number;
  reasoning?: "off" | "low" | "medium" | "high";
  signal?: AbortSignal;
  /** Who is asking, for cost attribution and budgets. */
  attribution: Attribution;
}

/** Tool definition after zod → JSON Schema conversion (what providers and the proxy see). */
export interface WireTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** Wire form of a ChatRequest (no zod objects, no AbortSignal) used by proxy mode and recordings. */
export interface WireChatRequest extends Omit<ChatRequest, "tools" | "signal"> {
  tools?: WireTool[];
}

export class LLMRequestError extends Error {
  constructor(readonly error: LLMError) {
    super(`[${error.provider}:${error.kind}] ${error.message}`);
    this.name = "LLMRequestError";
  }
}

export type EmbedTier = "ollama" | "google" | "local" | "none";

export interface EmbedResult {
  /** null when no embedder is available (degraded mode `no_embeddings`). */
  vectors: number[][] | null;
  model: string | null;
  dim: number | null;
  tier: EmbedTier;
  reason?: string;
}

/** Usage sink: the daemon wires this to the event log (llm.* / cost.* events). llm never imports events. */
export interface UsageSink {
  usage?(ev: { attribution: Attribution; profile?: Profile; model: ModelRef; usage: Usage }): void;
  fallback?(ev: { attribution: Attribution; profile: Profile; from: ModelRef; to: ModelRef; reason: string }): void;
  error?(ev: { attribution: Attribution; model: ModelRef; error: LLMError }): void;
}
