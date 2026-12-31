// What the gateway remembers of a project's event log: a terminal per agent, the lines worth reading as messages, the
// meetings, and the merges. High-volume events (tokens, tool output) only ever touch a bounded terminal.
import type { AgileEvent, AnyEvent } from "@agileforge/events";
import { clip } from "./text.ts";
import { clock } from "./wire.ts";

export const TERMINAL_LINES = 240;

const STORY = new Set([
  "meeting.started",
  "meeting.turn",
  "meeting.decision",
  "meeting.deadlock",
  "meeting.ended",
  "approval.requested",
  "approval.resolved",
  "agent.message",
  "agent.crashed",
  "git.merged",
  "git.conflict",
  "project.phase_changed",
  "project.paused",
  "project.resumed",
  "project.waiting",
  "llm.error",
  "project.error",
  "project.forked",
  "task.stage_changed",
  "supervisor.alert",
  "ingest.completed",
  "cost.budget_warning",
  "cost.budget_exceeded",
]);
/** Events that change nothing but a terminal: they never need the project state to be read again. */
const TERMINAL_ONLY = new Set([
  "tool.output",
  "agent.text_delta",
  "agent.thinking_summary",
  "llm.stream_delta",
  "llm.request",
  "qa.test_result",
]);

/** A model call that finished a step of the PRD, technical approach or design: the only sign of life while they are written. */
function isDocumentStep(ev: AnyEvent): boolean {
  return ev.type === "llm.usage" && ev.payload.purpose.startsWith("doc-");
}

export class ProjectFeed {
  lastSeq = 0;
  /** Everything worth telling, oldest first. */
  readonly story: AnyEvent[] = [];
  private readonly terminals = new Map<string, string[]>();
  /** The stream (thinking or speech) an agent's last terminal line belongs to, so deltas join up. */
  private readonly open = new Map<string, string>();

  /** Returns true when the project state may have changed too (not just a terminal). */
  add(ev: AnyEvent): boolean {
    this.lastSeq = Math.max(this.lastSeq, ev.seq);
    if (STORY.has(ev.type) || isDocumentStep(ev)) this.story.push(ev);
    if (ev.agentId) this.terminal(ev.agentId, ev);
    return !TERMINAL_ONLY.has(ev.type);
  }

  terminalOf(agentId: string): string[] {
    return this.terminals.get(agentId) ?? [];
  }

  of<T extends AnyEvent["type"]>(type: T): AgileEvent<T>[] {
    return this.story.filter((e) => e.type === type) as unknown as AgileEvent<T>[];
  }

  private push(agentId: string, line: string): void {
    const lines = this.terminals.get(agentId) ?? [];
    lines.push(line);
    if (lines.length > TERMINAL_LINES) lines.splice(0, lines.length - TERMINAL_LINES);
    this.terminals.set(agentId, lines);
    this.open.delete(agentId);
  }

  private stream(agentId: string, kind: string, mark: string, text: string, ts: number): void {
    if (!text.trim() && this.open.get(agentId) !== kind) return;
    const parts = text.replace(/\r/g, "").split("\n");
    for (const [i, part] of parts.entries()) {
      const lines = this.terminals.get(agentId);
      const last = lines?.at(-1);
      if (i === 0 && lines && last !== undefined && this.open.get(agentId) === kind && last.length < 600)
        lines[lines.length - 1] = last + part;
      else if (part.trim()) this.push(agentId, `${clock(ts)} ${mark} ${part}`);
      this.open.set(agentId, kind);
    }
  }

  private terminal(id: string, ev: AnyEvent): void {
    const at = clock(ev.ts);
    switch (ev.type) {
      case "tool.started":
        this.push(id, `${at} $ ${ev.payload.tool} ${clip(ev.payload.argsSummary, 300)}`);
        break;
      case "tool.output":
        for (const l of ev.payload.chunk.split(/\r?\n/).slice(0, 60))
          if (l.trim()) this.push(id, `${at}   ${clip(l, 300)}`);
        break;
      case "tool.completed": {
        const s = clip(ev.payload.summary.split("\n", 1)[0] ?? "", 200);
        this.push(id, `${at}   ${ev.payload.ok ? "ok" : "failed"} (${ev.payload.durationMs} ms) ${s}`);
        break;
      }
      case "tool.denied":
        this.push(id, `${at}   denied: ${ev.payload.reason}`);
        break;
      case "file.changed":
        this.push(id, `${at} ± ${ev.payload.path} +${ev.payload.added} -${ev.payload.removed}`);
        break;
      case "git.commit":
        this.push(id, `${at} commit ${ev.payload.sha.slice(0, 7)} ${ev.payload.message.split("\n", 1)[0]}`);
        break;
      case "git.merged":
        this.push(id, `${at} merged ${ev.payload.taskId} → ${ev.payload.integratedSha.slice(0, 7)}`);
        break;
      case "llm.error":
        this.push(id, `${at} ! model error (${ev.payload.kind}): ${clip(ev.payload.message, 200)}`);
        break;
      case "llm.fallback":
        this.push(id, `${at} ! switched model ${ev.payload.from} → ${ev.payload.to}`);
        break;
      case "agent.thinking_summary":
        this.stream(id, "think", "·", ev.payload.text, ev.ts);
        break;
      case "agent.text_delta":
        this.stream(id, "say", ">", ev.payload.text, ev.ts);
        break;
    }
  }
}
