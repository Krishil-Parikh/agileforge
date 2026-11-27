// Trace tree + optional OpenTelemetry export (TA §25.4; plan P12-01): phase → task → agent turn → LLM call / tool
// call, with timings, folded from the event log. An agent turn starts at each llm.usage of that agent+task; the tool
// calls that follow (tool.started → tool.completed/denied) belong to it. Export converts the tree to OTLP/JSON spans
// and POSTs to OTEL_EXPORTER_OTLP_ENDPOINT (/v1/traces) when one is configured — no SDK dependency.
import type { AnyEvent } from "@agileforge/events";

export interface Span {
  id: string;
  name: string;
  kind: "phase" | "task" | "turn" | "llm" | "tool";
  start: number;
  end: number;
  attrs: Record<string, string | number | boolean>;
  children: Span[];
}

let seq = 0;
const sid = () => (++seq).toString(16).padStart(16, "0");

/** The whole project as one forest of phase spans. */
export function traceTree(events: readonly AnyEvent[]): Span[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const phases: Span[] = [];
  let phase: Span | null = null;
  const tasks = new Map<string, Span>();
  const turns = new Map<string, Span>(); // `${agent}|${task}` → current turn
  const tools = new Map<string, Span>(); // callId → open tool span
  const openPhase = (name: string, ts: number) => {
    if (phase) phase.end = ts;
    phase = {
      id: sid(),
      name: `phase ${name}`,
      kind: "phase",
      start: ts,
      end: ts,
      attrs: { phase: name },
      children: [],
    };
    phases.push(phase);
    tasks.clear();
  };
  for (const e of sorted) {
    if (e.type === "project.phase_changed") {
      openPhase(e.payload.to, e.ts);
      continue;
    }
    if (!phase) openPhase("initializing", e.ts);
    const ph = phase!;
    ph.end = Math.max(ph.end, e.ts);
    const taskId = e.taskId ?? "(no task)";
    const taskSpan = () => {
      let t = tasks.get(taskId);
      if (!t) {
        t = {
          id: sid(),
          name: `task ${taskId}`,
          kind: "task",
          start: e.ts,
          end: e.ts,
          attrs: { taskId },
          children: [],
        };
        tasks.set(taskId, t);
        ph.children.push(t);
      }
      t.end = Math.max(t.end, e.ts);
      return t;
    };
    const agent = e.agentId ?? "(daemon)";
    const tk = `${agent}|${taskId}`;
    if (e.type === "llm.usage") {
      const t = taskSpan();
      const turn: Span = {
        id: sid(),
        name: `turn ${agent}`,
        kind: "turn",
        start: e.ts,
        end: e.ts,
        attrs: { agentId: agent },
        children: [],
      };
      turn.children.push({
        id: sid(),
        name: `llm ${e.payload.provider}/${e.payload.model}`,
        kind: "llm",
        start: e.ts,
        end: e.ts,
        attrs: {
          purpose: e.payload.purpose,
          profile: e.payload.profile ?? "?",
          inputTokens: e.payload.inputTokens,
          cachedInputTokens: e.payload.cachedInputTokens,
          outputTokens: e.payload.outputTokens,
          costUsd: e.payload.costUsd,
        },
        children: [],
      });
      t.children.push(turn);
      turns.set(tk, turn);
    } else if (e.type === "tool.started") {
      const t = taskSpan();
      let turn = turns.get(tk);
      if (!turn) {
        turn = {
          id: sid(),
          name: `turn ${agent}`,
          kind: "turn",
          start: e.ts,
          end: e.ts,
          attrs: { agentId: agent },
          children: [],
        };
        t.children.push(turn);
        turns.set(tk, turn);
      }
      const span: Span = {
        id: sid(),
        name: `tool ${e.payload.tool}`,
        kind: "tool",
        start: e.ts,
        end: e.ts,
        attrs: { tool: e.payload.tool, args: e.payload.argsSummary },
        children: [],
      };
      turn.children.push(span);
      tools.set(e.payload.callId, span);
    } else if (e.type === "tool.completed" || e.type === "tool.denied") {
      const span = tools.get(e.payload.callId);
      if (!span) continue;
      tools.delete(e.payload.callId);
      span.end = e.type === "tool.completed" ? span.start + e.payload.durationMs : e.ts;
      span.attrs.ok = e.type === "tool.completed" ? e.payload.ok : false;
      if (e.type === "tool.denied") span.attrs.denied = e.payload.reason;
      const turn = turns.get(tk);
      if (turn) turn.end = Math.max(turn.end, span.end);
    }
  }
  return phases;
}

/** Spans of one task (the TUI inspector's "trace tree for the selected turn"). */
export function taskTrace(tree: readonly Span[], taskId: string): Span[] {
  return tree.flatMap((p) => p.children.filter((t) => t.attrs.taskId === taskId));
}

/** Indented text rendering with durations (TUI + `--plain`). */
export function renderTrace(spans: readonly Span[], depth = 0): string[] {
  const out: string[] = [];
  for (const s of spans) {
    const ms = Math.max(0, s.end - s.start);
    const cost = typeof s.attrs.costUsd === "number" ? ` $${(s.attrs.costUsd as number).toFixed(4)}` : "";
    const bad = s.attrs.ok === false ? " ✗" : "";
    out.push(`${"  ".repeat(depth)}${s.name} ${ms}ms${cost}${bad}`);
    out.push(...renderTrace(s.children, depth + 1));
  }
  return out;
}

const hex32 = (s: string) => s.padStart(32, "0").slice(-32);

/** OTLP/JSON (`/v1/traces` body) for a span forest; one trace per project. */
export function toOtlp(spans: readonly Span[], o: { projectId: string; service?: string }) {
  const traceId = hex32(Buffer.from(o.projectId).toString("hex"));
  const flat: object[] = [];
  const walk = (s: Span, parent?: string) => {
    flat.push({
      traceId,
      spanId: s.id,
      ...(parent ? { parentSpanId: parent } : {}),
      name: s.name,
      kind: 1,
      startTimeUnixNano: `${s.start}000000`,
      endTimeUnixNano: `${Math.max(s.end, s.start)}000000`,
      attributes: Object.entries(s.attrs).map(([key, v]) => ({
        key: `agileforge.${key}`,
        value:
          typeof v === "number"
            ? Number.isInteger(v)
              ? { intValue: String(v) }
              : { doubleValue: v }
            : typeof v === "boolean"
              ? { boolValue: v }
              : { stringValue: String(v) },
      })),
    });
    for (const c of s.children) walk(c, s.id);
  };
  for (const s of spans) walk(s);
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: o.service ?? "agileforge" } },
            { key: "agileforge.project", value: { stringValue: o.projectId } },
          ],
        },
        scopeSpans: [{ scope: { name: "@agileforge/telemetry" }, spans: flat }],
      },
    ],
  };
}

/** POST to an OTLP/HTTP collector if configured; returns false (never throws) when not configured or unreachable. */
export async function exportOtlp(
  spans: readonly Span[],
  o: { projectId: string; endpoint?: string | undefined; fetchImpl?: typeof fetch },
): Promise<boolean> {
  const endpoint = o.endpoint ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) return false;
  const url = endpoint.replace(/\/+$/, "").endsWith("/v1/traces")
    ? endpoint
    : `${endpoint.replace(/\/+$/, "")}/v1/traces`;
  const r = await (o.fetchImpl ?? fetch)(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(toOtlp(spans, o)),
  }).catch(() => null);
  return !!r?.ok;
}
