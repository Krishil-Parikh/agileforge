// Middleware chain (pattern from DeepAgents, vendor/deepagents: each concern is one ordered middleware; cache-stable
// parts first, volatile memory injection after caching). A middleware transforms the request built for each turn.
import type { Message } from "@agileforge/llm";

export interface TurnRequest {
  /** Cache-stable prefix parts: identity, role body, project instructions, skills index. */
  stable: string[];
  /** Volatile parts: mode fragment, task context, memory pack, recent events. */
  volatile: string[];
  /** Conversation transcript (from the session). */
  messages: Message[];
  turn: number;
  agentId: string;
  taskId?: string;
  mode: string;
}

export interface Middleware {
  name: string;
  /** Lower runs first. Slots from TA §9.1: 10 patch-tool-calls, 20 instructions, 30 skills, 40 cache, 50 memory, 60 compaction, 70 sanitize. */
  order: number;
  beforeModel?(req: TurnRequest): TurnRequest | Promise<TurnRequest>;
}

export class MiddlewareChain {
  private list: Middleware[] = [];

  use(m: Middleware): this {
    this.list = [...this.list.filter((x) => x.name !== m.name), m].sort((a, b) => a.order - b.order);
    return this;
  }

  names(): string[] {
    return this.list.map((m) => m.name);
  }

  async run(req: TurnRequest): Promise<TurnRequest> {
    let r = req;
    for (const m of this.list) if (m.beforeModel) r = await m.beforeModel(r);
    return r;
  }
}

/**
 * patch-tool-calls (pattern from DeepAgents): after an interruption the transcript can end with tool calls that
 * never got results; providers reject that. Add a synthetic "interrupted" result for each dangling call.
 */
export const patchToolCalls: Middleware = {
  name: "patch-tool-calls",
  order: 10,
  beforeModel(req) {
    const answered = new Set<string>();
    for (const m of req.messages) for (const p of m.content) if (p.type === "tool_result") answered.add(p.callId);
    const out: Message[] = [];
    for (let i = 0; i < req.messages.length; i++) {
      const m = req.messages[i]!;
      out.push(m);
      if (m.role !== "assistant") continue;
      const dangling = m.content.filter((p) => p.type === "tool_call" && !answered.has(p.id));
      const next = req.messages[i + 1];
      if (dangling.length && (!next || next.role !== "tool")) {
        out.push({
          role: "tool",
          content: dangling.map((p) => ({
            type: "tool_result" as const,
            callId: (p as { id: string }).id,
            toolName: (p as { name: string }).name,
            content:
              "Tool call was interrupted before it returned a result. It may or may not have run; check before retrying.",
            isError: true,
          })),
        });
      }
    }
    return { ...req, messages: out };
  },
};

/** Static instructions + identity (cache-stable). */
export function instructions(parts: () => string[]): Middleware {
  return {
    name: "instructions",
    order: 20,
    beforeModel: (req) => ({ ...req, stable: [...parts(), ...req.stable] }),
  };
}

/** Volatile context provider (task card, memory pack, recent events). */
export function volatileContext(
  name: string,
  order: number,
  get: (req: TurnRequest) => string | Promise<string>,
): Middleware {
  return {
    name,
    order,
    async beforeModel(req) {
      const text = await get(req);
      return text ? { ...req, volatile: [...req.volatile, text] } : req;
    },
  };
}
