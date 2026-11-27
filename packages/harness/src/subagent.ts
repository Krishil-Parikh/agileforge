// Subagent (plan P11-07; TA §8.3 "subagents / task splitting", vendor-map: pattern from pi packages/agent): a short-
// lived, isolated researcher an agent spawns to answer one question without polluting its own context. Isolated:
// a fresh throwaway session + ledger, read-only tools only (any tool that mutates is withheld), a small turn budget
// and the `cheap` profile by default. What it returns is untrusted model output — callers wrap it with the
// sanitize middleware's tagging (P11-08) before it re-enters a prompt.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LLMClient, Profile } from "@agileforge/llm";
import type { Tool, ToolContext } from "@agileforge/tools";
import { Ledger } from "./ledger.ts";
import { AgentLoop, type EventSink, type LoopResult } from "./loop.ts";
import { instructions, MiddlewareChain } from "./middleware.ts";
import { MessageQueue, userText } from "./queue.ts";
import { Session } from "./session.ts";

export const SUBAGENT_MAX_TURNS = 8;

export interface SubagentResult {
  answer: string;
  stopReason: LoopResult["stopReason"];
  turns: number;
  /** Names of the tools it was allowed (all read-only). */
  tools: string[];
}

export async function runSubagent(o: {
  llm: LLMClient;
  question: string;
  tools: Tool[];
  toolContext: ToolContext;
  attribution: { projectId: string; agentId: string; taskId?: string };
  profile?: Profile;
  maxTurns?: number;
  sink?: EventSink;
  signal?: AbortSignal;
}): Promise<SubagentResult> {
  const readOnly = o.tools.filter((t) => !t.mutates);
  const dir = mkdtempSync(join(tmpdir(), "af-subagent-"));
  const id = `${o.attribution.agentId}~sub`;
  try {
    const chain = new MiddlewareChain().use(
      instructions(() => [
        "You are a subagent: a short-lived researcher answering ONE question for the agent that spawned you.",
        "You can only read (no edits, no commits, no shell). Investigate with your tools, then reply with a concise " +
          "answer that cites file paths and line numbers. If you cannot find it, say what you checked.",
      ]),
    );
    const loop = new AgentLoop({
      llm: o.llm,
      session: Session.open(join(dir, "session.jsonl"), id),
      ledger: new Ledger(join(dir, "ledger.jsonl")),
      tools: readOnly,
      chain,
      queue: new MessageQueue(),
      ...(o.sink ? { sink: o.sink } : {}),
      toolContext: { ...o.toolContext, agentId: id, checkWrite: () => "subagents are read-only" },
      profile: o.profile ?? "cheap",
      attribution: { ...o.attribution, agentId: id },
      maxTurns: Math.min(o.maxTurns ?? SUBAGENT_MAX_TURNS, SUBAGENT_MAX_TURNS),
      // Read-only tools never need a human; anything else was already withheld.
      ask: async () => false,
    });
    const r = await loop.run([userText(o.question)], o.signal);
    return { answer: r.finalText.trim(), stopReason: r.stopReason, turns: r.turns, tools: readOnly.map((t) => t.name) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
