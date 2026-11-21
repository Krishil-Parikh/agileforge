// Prompt-cache friendliness (pattern from DeepAgents' middleware ordering, TA §8.7):
// the cache-stable prefix (identity, role, project instructions, skills index) goes first and is marked with a
// breakpoint; volatile parts (mode, task, memory, recent events) come after. Gemini caches identical prefixes
// implicitly and pi-ai passes a sessionId; Ollama keeps the KV cache warm for an identical prefix. Either way the
// win comes from never reordering the stable prefix.
import type { Message } from "../types.ts";

export interface PromptParts {
  stable: string[];
  volatile: string[];
}

/** Builds the leading system messages: one stable (breakpoint) + one volatile. */
export function composeSystem(parts: PromptParts): Message[] {
  const out: Message[] = [];
  const stable = parts.stable.filter(Boolean).join("\n\n");
  const volatile = parts.volatile.filter(Boolean).join("\n\n");
  if (stable) out.push({ role: "system", content: [{ type: "text", text: stable }], cacheBreakpoint: true });
  if (volatile) out.push({ role: "system", content: [{ type: "text", text: volatile }] });
  return out;
}

/** Stable-prefix fingerprint, so callers (and tests) can assert the prefix did not change between turns. */
export function prefixKey(messages: Message[]): string {
  const idx = messages.findIndex((m) => m.cacheBreakpoint);
  const prefix = idx >= 0 ? messages.slice(0, idx + 1) : [];
  return String(Bun.hash(JSON.stringify(prefix)));
}
