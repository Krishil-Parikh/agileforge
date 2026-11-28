// Call traces (shared/trace.ts): every LLM, tool and memory call with its full input and output. Read-only.
import { join } from "node:path";
import type { ProjectHub } from "@agileforge/orchestrator";
import { readTraces, type TraceKind } from "@agileforge/shared";
import { type HttpRouter, json } from "./http.ts";

const KINDS = new Set<TraceKind>(["llm", "tool", "memory", "http"]);

export function tracesRoutes(r: HttpRouter, deps: { hub: ProjectHub }) {
  r.get("/projects/:id/traces", (_q, p, url) => {
    const rt = deps.hub.get(p.id!);
    const q = url.searchParams;
    const kinds = (q.get("kind") ?? "").split(",").filter((k): k is TraceKind => KINDS.has(k as TraceKind));
    const limit = Math.min(2000, Math.max(1, Number(q.get("limit") ?? 200) || 200));
    const records = readTraces(join(rt.paths.logs, "trace"), {
      ...(kinds.length ? { kind: kinds } : {}),
      ...(q.get("agent") ? { agentId: q.get("agent")! } : {}),
      ...(q.get("task") ? { taskId: q.get("task")! } : {}),
      ...(q.get("q") ? { text: q.get("q")! } : {}),
      ...(q.get("since") ? { since: Number(q.get("since")) } : {}),
      limit,
    });
    // ?summary=1: the list view (no bodies) — the TUI fetches one record's full body by id.
    if (q.get("summary") === "1")
      return json(
        records.map(({ input: _i, output: _o, ...rest }) => ({
          ...rest,
          preview: preview(_i, _o, rest.kind),
        })),
      );
    const id = q.get("id");
    return json(id ? (records.find((x) => x.id === id) ?? null) : records);
  });
}

/** One line for the list: the tool args / the last user message / the memory query. */
function preview(input: unknown, output: unknown, kind: string): string {
  const s = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v ?? ""));
  if (kind === "llm") {
    const msgs =
      (input as { messages?: { role: string; content: { type: string; text?: string }[] }[] })?.messages ?? [];
    const last = [...msgs].reverse().find((m) => m.role === "user");
    const text = last?.content?.find((c) => c.type === "text")?.text ?? "";
    const out = (output as { text?: string; toolCalls?: { name: string }[] }) ?? {};
    const answer = out.text?.trim() || (out.toolCalls ?? []).map((t) => `→ ${t.name}`).join(" ");
    return `${text.replace(/\s+/g, " ").slice(0, 80)}  ⇒  ${answer.replace(/\s+/g, " ").slice(0, 80)}`;
  }
  return s(input).replace(/\s+/g, " ").slice(0, 160);
}
