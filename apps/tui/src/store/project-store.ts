// Client state for one open project: snapshot + reducer over events (design §9).
// Pure functions only — no rendering, no I/O — so every screen's logic is testable without a terminal.
// The UI never changes daemon-owned state optimistically; it waits for the resulting event.
import type { AgentView, AnyEvent, ApprovalView, ProjectState, TaskView } from "@agileforge/events";

export interface DiffEntry {
  seq: number;
  ts: number;
  agentId: string | null;
  taskId: string | null;
  path: string;
  diff: string;
  added: number;
  removed: number;
  callId?: string;
}

export interface ToolRow {
  callId: string;
  agentId: string | null;
  tool: string;
  argsSummary: string;
  startedAt: number;
  durationMs?: number;
  ok?: boolean;
  summary?: string;
  denied?: string;
  output: string;
}

export interface ClientState {
  snapshot: ProjectState | null;
  events: AnyEvent[];
  lastSeq: number;
  diffs: DiffEntry[];
  tools: Map<string, ToolRow>;
  /** Streaming assistant text per agent (Agent Detail / Meeting Room). */
  streams: Map<string, string>;
  online: boolean;
  /** Set when an event implies state the reducer can't rebuild locally; the client refetches the snapshot. */
  stale: boolean;
}

export const MAX_EVENTS = 500;
export const MAX_DIFFS = 300;
export const MAX_STREAM_CHARS = 20_000;

export function emptyState(): ClientState {
  return {
    snapshot: null,
    events: [],
    lastSeq: 0,
    diffs: [],
    tools: new Map(),
    streams: new Map(),
    online: false,
    stale: false,
  };
}

export function fromSnapshot(s: ProjectState, prev: ClientState = emptyState()): ClientState {
  return { ...prev, snapshot: s, lastSeq: Math.max(prev.lastSeq, s.lastSeq), stale: false };
}

function mapAgents(s: ProjectState, id: string | null | undefined, fn: (a: AgentView) => AgentView): ProjectState {
  if (!id) return s;
  return { ...s, agents: s.agents.map((a) => (a.id === id ? fn(a) : a)) };
}

function mapTasks(s: ProjectState, id: string | null | undefined, fn: (t: TaskView) => TaskView): ProjectState {
  if (!id) return s;
  return { ...s, tasks: s.tasks.map((t) => (t.id === id ? fn(t) : t)) };
}

/** Applies one event. Events at or below lastSeq are ignored (idempotent on replay/reconnect). */
export function reduce(state: ClientState, ev: AnyEvent): ClientState {
  if (ev.seq <= state.lastSeq && state.lastSeq !== 0) return state;
  const events =
    state.events.length >= MAX_EVENTS ? [...state.events.slice(-MAX_EVENTS + 1), ev] : [...state.events, ev];
  let next: ClientState = { ...state, events, lastSeq: ev.seq };
  let s = next.snapshot;

  switch (ev.type) {
    case "project.phase_changed":
      if (s) s = { ...s, project: { ...s.project, phase: ev.payload.to } };
      next.stale = true;
      break;
    case "project.paused":
      if (s) s = { ...s, project: { ...s.project, paused: true, badge: "PAUSED" } };
      break;
    case "project.resumed":
      if (s) s = { ...s, project: { ...s.project, paused: false } };
      next.stale = true;
      break;
    case "project.forked":
    case "checkpoint.restored":
    case "checkpoint.created":
    case "agent.spawned":
    case "doc.generated":
    case "git.merged":
      next.stale = true;
      break;
    case "agent.status_changed":
      if (s) s = mapAgents(s, ev.agentId, (a) => ({ ...a, status: ev.payload.to }));
      break;
    case "agent.mode_changed":
      if (s) s = mapAgents(s, ev.agentId, (a) => ({ ...a, mode: ev.payload.to }));
      break;
    case "agent.crashed":
      if (s) s = mapAgents(s, ev.agentId, (a) => ({ ...a, status: "error" }));
      break;
    case "agent.text_delta":
    case "llm.stream_delta": {
      if (!ev.agentId) break;
      const prev = next.streams.get(ev.agentId) ?? "";
      const streams = new Map(next.streams);
      streams.set(ev.agentId, (prev + ev.payload.text).slice(-MAX_STREAM_CHARS));
      next = { ...next, streams };
      break;
    }
    case "llm.usage":
      if (s)
        s = mapAgents(s, ev.agentId, (a) => ({
          ...a,
          tokensIn: a.tokensIn + ev.payload.inputTokens,
          tokensCached: a.tokensCached + ev.payload.cachedInputTokens,
          tokensOut: a.tokensOut + ev.payload.outputTokens,
          costUsd: a.costUsd + ev.payload.costUsd,
        }));
      if (s) s = { ...s, project: { ...s.project, spentUsd: s.project.spentUsd + ev.payload.costUsd } };
      break;
    case "tool.started": {
      const tools = new Map(next.tools);
      tools.set(ev.payload.callId, {
        callId: ev.payload.callId,
        agentId: ev.agentId ?? null,
        tool: ev.payload.tool,
        argsSummary: ev.payload.argsSummary,
        startedAt: ev.ts,
        output: "",
      });
      next = { ...next, tools };
      if (s) s = mapAgents(s, ev.agentId, (a) => ({ ...a, doing: `${ev.payload.tool} ${ev.payload.argsSummary}` }));
      break;
    }
    case "tool.output": {
      const row = next.tools.get(ev.payload.callId);
      if (row) {
        const tools = new Map(next.tools);
        tools.set(row.callId, { ...row, output: (row.output + ev.payload.chunk).slice(-8000) });
        next = { ...next, tools };
      }
      break;
    }
    case "tool.completed": {
      const row = next.tools.get(ev.payload.callId);
      const tools = new Map(next.tools);
      tools.set(ev.payload.callId, {
        ...(row ?? {
          callId: ev.payload.callId,
          agentId: ev.agentId ?? null,
          tool: ev.payload.tool,
          argsSummary: "",
          startedAt: ev.ts,
          output: "",
        }),
        ok: ev.payload.ok,
        summary: ev.payload.summary,
        durationMs: ev.payload.durationMs,
      });
      next = { ...next, tools: trimMap(tools, 400) };
      break;
    }
    case "tool.denied": {
      const row = next.tools.get(ev.payload.callId);
      if (row) {
        const tools = new Map(next.tools);
        tools.set(row.callId, { ...row, ok: false, denied: ev.payload.reason });
        next = { ...next, tools };
      }
      break;
    }
    case "file.changed": {
      const d: DiffEntry = {
        seq: ev.seq,
        ts: ev.ts,
        agentId: ev.agentId ?? null,
        taskId: ev.taskId ?? null,
        path: ev.payload.path,
        diff: ev.payload.diff,
        added: ev.payload.added,
        removed: ev.payload.removed,
        ...(ev.payload.callId ? { callId: ev.payload.callId } : {}),
      };
      next = { ...next, diffs: [...next.diffs.slice(-MAX_DIFFS + 1), d] };
      break;
    }
    case "task.stage_changed":
      if (s) s = mapTasks(s, ev.taskId, (t) => ({ ...t, stage: ev.payload.to }));
      break;
    case "approval.requested":
      if (s && !s.approvals.some((a) => a.id === ev.payload.approvalId)) {
        const a: ApprovalView = {
          id: ev.payload.approvalId,
          kind: ev.payload.kind,
          title: ev.payload.title,
          agentId: ev.agentId ?? null,
          status: "pending",
          payload: {},
          response: null,
          createdAt: ev.ts,
          resolvedAt: null,
          blocking: ev.payload.blocking,
        };
        s = {
          ...s,
          approvals: [a, ...s.approvals],
          project: { ...s.project, pendingApprovals: s.project.pendingApprovals + 1 },
        };
      }
      next.stale = true;
      break;
    case "approval.resolved":
      if (s) {
        const was = s.approvals.find((a) => a.id === ev.payload.approvalId);
        s = {
          ...s,
          approvals: s.approvals.map((a) =>
            a.id === ev.payload.approvalId ? { ...a, status: ev.payload.status, resolvedAt: ev.ts } : a,
          ),
          project: {
            ...s.project,
            pendingApprovals: Math.max(0, s.project.pendingApprovals - (was?.status === "pending" ? 1 : 0)),
          },
        };
      }
      break;
    default:
      break;
  }
  if (s && s !== next.snapshot) next = { ...next, snapshot: { ...s, lastSeq: ev.seq } };
  return next;
}

export function reduceAll(state: ClientState, evs: AnyEvent[]): ClientState {
  return evs.reduce(reduce, state);
}

function trimMap<K, V>(m: Map<K, V>, max: number): Map<K, V> {
  if (m.size <= max) return m;
  return new Map([...m.entries()].slice(m.size - max));
}
