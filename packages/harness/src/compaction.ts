// Session compaction (adapted from the approach in vendor/opencode/packages/core/src/session/compaction.ts:
// summarise older turns once the context passes a threshold, keep the most recent turns verbatim, and never split a
// tool call from its result). Summaries use the `cheap` profile through @agileforge/llm.
import { estimateTokens, type LLMClient, type Message, textOf } from "@agileforge/llm";
import type { MessageEntry, Session } from "./session.ts";

export interface CompactionConfig {
  /** Context window of the active model, tokens. */
  window: number;
  /** Compact when the transcript exceeds this fraction of the window. */
  threshold: number;
  /** Tokens of recent transcript to keep verbatim. */
  keepRecent: number;
}

export const DEFAULT_COMPACTION: CompactionConfig = { window: 32_768, threshold: 0.75, keepRecent: 6_000 };

export const SUMMARY_PROMPT = `Summarise the earlier part of this agent session so work can continue without it.
Keep: the task goal, decisions made, files created/changed (paths), commands run and their outcomes, test results,
open problems, and what the next step was. Be factual and terse. Do not invent anything.`;

/** Index of the first entry to keep: walk back from the end until `keepRecent` tokens, never splitting a tool pair. */
export function splitPoint(entries: MessageEntry[], keepRecent: number): number {
  let tokens = 0;
  let i = entries.length;
  while (i > 0) {
    const t = estimateTokens([entries[i - 1]!.message]);
    if (tokens + t > keepRecent) break;
    tokens += t;
    i--;
  }
  // Don't start the kept window on a tool result (its call would be summarised away).
  while (i < entries.length && entries[i]!.message.role === "tool") i++;
  return i;
}

export function needsCompaction(messages: Message[], cfg: CompactionConfig): boolean {
  return estimateTokens(messages) > cfg.window * cfg.threshold;
}

export async function compact(
  session: Session,
  llm: Pick<LLMClient, "complete">,
  cfg: CompactionConfig,
  attribution: { projectId: string; agentId: string; taskId?: string },
): Promise<boolean> {
  const entries = session.messageEntries();
  const cut = splitPoint(entries, cfg.keepRecent);
  if (cut <= 1 || cut >= entries.length) return false;
  const older = entries.slice(0, cut).map((e) => e.message);
  const transcript = older
    .map(
      (m) =>
        `${m.role.toUpperCase()}: ${m.content
          .map((p) =>
            p.type === "text"
              ? p.text
              : p.type === "tool_call"
                ? `[call ${p.name} ${JSON.stringify(p.args).slice(0, 400)}]`
                : p.type === "tool_result"
                  ? `[result ${p.content.slice(0, 600)}]`
                  : "",
          )
          .join(" ")}`,
    )
    .join("\n");
  const r = await llm.complete({
    profile: "cheap",
    messages: [
      { role: "system", content: [{ type: "text", text: SUMMARY_PROMPT }] },
      { role: "user", content: [{ type: "text", text: transcript.slice(-60_000) }] },
    ],
    maxOutputTokens: 1500,
    attribution: { ...attribution, purpose: "compaction" },
  });
  session.addCompaction(textOf(r.message), entries[cut]!.id, estimateTokens(older));
  return true;
}
