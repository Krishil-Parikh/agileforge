// pi-ai stream events → StreamEvent (one shape for every provider).
import type { PiAssistant, PiEvent } from "../providers/pi-bridge.ts";
import { classifyError } from "../reliability/classify.ts";
import type { LLMError, ModelRef, StopReason, StreamEvent, Usage } from "../types.ts";

export interface NormalizeOptions {
  model: ModelRef;
  /** Converts provider usage into ours (cost computed from our catalog). */
  usage: (u: { input: number; output: number; cacheRead: number; cost: { total: number } }) => Usage;
}

const STOP: Record<string, StopReason> = {
  stop: "end",
  toolUse: "tool_use",
  length: "max_tokens",
  deferred: "end",
};

export async function* normalizePi(
  events: AsyncIterable<PiEvent>,
  opts: NormalizeOptions,
): AsyncGenerator<StreamEvent> {
  const toolIds = new Map<number, { id: string; name: string }>();
  let lastUsage: PiAssistant["usage"] | undefined;
  try {
    for await (const ev of events) {
      switch (ev.type) {
        case "text_delta":
          yield { type: "text_delta", text: (ev as { delta: string }).delta };
          break;
        case "thinking_delta":
          yield { type: "reasoning_delta", text: (ev as { delta: string }).delta };
          break;
        case "toolcall_start": {
          const e = ev as { contentIndex: number; partial: PiAssistant };
          const tc = e.partial.content[e.contentIndex] as { id?: string; name?: string } | undefined;
          const id = tc?.id || `call_${e.contentIndex}_${Date.now().toString(36)}`;
          const name = tc?.name ?? "";
          toolIds.set(e.contentIndex, { id, name });
          yield { type: "tool_call_start", id, name };
          break;
        }
        case "toolcall_delta": {
          const e = ev as { contentIndex: number; delta: string };
          const t = toolIds.get(e.contentIndex);
          if (t) yield { type: "tool_call_delta", id: t.id, argsJsonDelta: e.delta };
          break;
        }
        case "toolcall_end": {
          const e = ev as {
            contentIndex: number;
            toolCall: { id: string; name: string; arguments: unknown; thoughtSignature?: string };
          };
          const known = toolIds.get(e.contentIndex);
          const id = e.toolCall.id || known?.id || `call_${e.contentIndex}`;
          if (!known) yield { type: "tool_call_start", id, name: e.toolCall.name };
          yield {
            type: "tool_call_end",
            id,
            name: e.toolCall.name,
            args: e.toolCall.arguments ?? {},
            ...(e.toolCall.thoughtSignature ? { providerMeta: { thoughtSignature: e.toolCall.thoughtSignature } } : {}),
          };
          break;
        }
        case "done": {
          const e = ev as { reason: string; message: PiAssistant };
          lastUsage = e.message.usage;
          yield { type: "usage", usage: opts.usage(lastUsage) };
          yield { type: "done", stopReason: STOP[e.reason] ?? "end", model: opts.model };
          return;
        }
        case "error": {
          const e = ev as { reason: "aborted" | "error"; error: PiAssistant };
          if (e.error.usage) yield { type: "usage", usage: opts.usage(e.error.usage) };
          if (e.reason === "aborted") {
            yield { type: "done", stopReason: "aborted", model: opts.model };
          } else {
            yield {
              type: "error",
              error: classifyError(opts.model.provider, e.error.errorMessage ?? "provider error"),
            };
          }
          return;
        }
        default:
          break;
      }
    }
    yield { type: "done", stopReason: "end", model: opts.model };
  } catch (e) {
    const err: LLMError = classifyError(opts.model.provider, e);
    yield { type: "error", error: err };
  }
}
