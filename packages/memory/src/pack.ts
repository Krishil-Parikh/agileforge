// Memory pack (TA §13.5): what one agent turn sees. Never the whole vault; every section has a token budget.
import { estimateTokens } from "./chunk.ts";
import type { Hit } from "./store.ts";

export interface PackBudgets {
  always: number; // constraints.md + hot.md + task card + touched contracts
  graph: number; // graph-first neighbourhood of the task's target symbols
  search: number; // hybrid search top-k chunks
  private: number; // the agent's own recent notes on this task
}
export const DEFAULT_BUDGETS: PackBudgets = { always: 1500, graph: 2000, search: 3000, private: 1000 };

export interface PackInput {
  constraints?: string;
  hot?: string;
  taskCard?: string;
  contracts?: Array<{ name: string; text: string }>;
  graph?: string;
  hits?: Hit[];
  privateNotes?: Array<{ path: string; text: string }>;
}

export interface MemoryPack {
  text: string;
  sections: Record<keyof PackBudgets, number>;
  truncated: string[];
}

function fit(text: string, budget: number): { text: string; cut: boolean } {
  if (estimateTokens(text) <= budget) return { text, cut: false };
  const chars = budget * 4;
  const cutAt = text.lastIndexOf("\n", chars);
  return { text: `${text.slice(0, cutAt > chars / 2 ? cutAt : chars)}\n…(truncated to budget)`, cut: true };
}

function fill(parts: string[], budget: number): { text: string; cut: boolean } {
  const out: string[] = [];
  let used = 0;
  let cut = false;
  for (const p of parts) {
    const t = estimateTokens(p);
    if (used + t > budget) {
      const rest = budget - used;
      if (rest > 80) out.push(fit(p, rest).text);
      cut = true;
      break;
    }
    out.push(p);
    used += t;
  }
  return { text: out.join("\n\n"), cut };
}

export function buildPack(input: PackInput, budgets: PackBudgets = DEFAULT_BUDGETS): MemoryPack {
  const truncated: string[] = [];
  const sec = (name: keyof PackBudgets, title: string, r: { text: string; cut: boolean }) => {
    if (r.cut) truncated.push(name);
    return r.text.trim() ? `## ${title}\n\n${r.text.trim()}` : "";
  };
  const always = fill(
    [
      input.constraints ? `### Constraints\n${input.constraints.trim()}` : "",
      input.taskCard ? `### Task card\n${input.taskCard.trim()}` : "",
      ...(input.contracts ?? []).map((c) => `### Contract: ${c.name}\n${c.text.trim()}`),
      input.hot ? `### Hot facts\n${input.hot.trim()}` : "",
    ].filter(Boolean),
    budgets.always,
  );
  const graph = fit(input.graph ?? "", budgets.graph);
  const search = fill(
    (input.hits ?? []).map((h) => `### ${h.chunk.path} — ${h.chunk.heading}\n${h.chunk.text}`),
    budgets.search,
  );
  const priv = fill(
    (input.privateNotes ?? []).map((n) => `### ${n.path}\n${n.text.trim()}`),
    budgets.private,
  );
  const blocks = [
    sec("always", "Always in context", always),
    sec("graph", "Code graph (target symbols and neighbours)", graph),
    sec("search", "Relevant project memory", search),
    sec("private", "Your private notes on this task", priv),
  ].filter(Boolean);
  return {
    text: blocks.length ? `# Memory pack\n\n${blocks.join("\n\n")}` : "",
    sections: {
      always: estimateTokens(always.text),
      graph: estimateTokens(graph.text),
      search: estimateTokens(search.text),
      private: estimateTokens(priv.text),
    },
    truncated,
  };
}
