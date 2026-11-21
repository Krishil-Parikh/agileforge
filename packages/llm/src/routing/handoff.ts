// Converting a transcript when switching provider mid-session (TA §7.3 fallback, §7.4 "cross-provider handoff").
// Our transcript format is already provider-neutral, and pi-ai's transform-messages handles the remaining
// per-API details. What must not cross providers is provider-private state: Gemini thought signatures are only
// valid for Gemini. Tool calls/results are kept so the new model sees the full history.
import type { Message, ModelRef } from "../types.ts";

export function handoff(messages: Message[], from: ModelRef | undefined, to: ModelRef): Message[] {
  if (to.provider === "google" && (!from || from.provider === "google")) return messages;
  return messages.map((m) => {
    if (!m.content.some((p) => p.type === "tool_call" && p.providerMeta)) return m;
    return {
      ...m,
      content: m.content.map((p) => {
        if (p.type !== "tool_call" || !p.providerMeta) return p;
        const { providerMeta: _drop, ...rest } = p;
        return rest;
      }),
    };
  });
}
