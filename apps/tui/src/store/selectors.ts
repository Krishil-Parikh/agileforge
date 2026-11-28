// Derived views over ClientState used by panels.
import type { AnyEvent } from "@agileforge/events";
import type { ClientState } from "./project-store.ts";

export const pendingApprovals = (s: ClientState) => s.snapshot?.approvals.filter((a) => a.status === "pending") ?? [];

export const blockingApprovals = (s: ClientState) => pendingApprovals(s).filter((a) => a.blocking);

export const tasksByStage = (s: ClientState) => {
  const cols: Record<string, string[]> = { blocked: [], queued: [], working: [], merging: [], done: [] };
  for (const t of s.snapshot?.tasks ?? []) {
    const col =
      t.stage === "blocked" || t.stage.startsWith("needs_human")
        ? "blocked"
        : t.stage === "working_queued"
          ? "queued"
          : t.stage === "working"
            ? "working"
            : t.stage === "merging" || t.stage === "qa_testing"
              ? "merging"
              : t.stage === "done"
                ? "done"
                : null;
    if (col) cols[col]!.push(t.id);
  }
  return cols;
};

/** One-line human summary of an event for the live event stream (design §3). */
export function describe(ev: AnyEvent): string {
  switch (ev.type) {
    case "tool.started":
      return `${ev.payload.tool} ${ev.payload.argsSummary}`;
    case "tool.completed":
      return `${ev.payload.ok ? "✓" : "✕"} ${ev.payload.tool} ${ev.payload.summary} · ${ev.payload.durationMs}ms`;
    case "tool.denied":
      return `⊘ ${ev.payload.tool} denied: ${ev.payload.reason}`;
    case "file.changed":
      return `edit ${ev.payload.path} +${ev.payload.added} −${ev.payload.removed}`;
    case "project.phase_changed":
      return `phase ${ev.payload.from} → ${ev.payload.to}`;
    case "project.error":
      return `✕ ${ev.payload.phase} failed: ${ev.payload.message}${ev.payload.willRetry ? ` (attempt ${ev.payload.attempt}, retrying)` : ""}`;
    case "project.waiting":
      return `⏸ waiting for you: ${ev.payload.reason} (${ev.payload.hint})`;
    case "project.created":
      return `project created (${ev.payload.sourceType})`;
    case "agent.mode_changed":
      return `mode ${ev.payload.from} → ${ev.payload.to}`;
    case "agent.status_changed":
      // §7.5 agent crashed: a row in the event stream that says so in words, not only colour.
      return ev.payload.to === "error"
        ? `✕ crashed (was ${ev.payload.from})${(ev.payload as { reason?: string }).reason ? `: ${(ev.payload as { reason?: string }).reason}` : ""}`
        : `status ${ev.payload.from} → ${ev.payload.to}`;
    case "agent.message":
      return `→ ${ev.payload.to}: ${ev.payload.body}`;
    case "llm.usage":
      return `llm ${ev.payload.model} in ${ev.payload.inputTokens} out ${ev.payload.outputTokens} $${ev.payload.costUsd.toFixed(4)}`;
    case "llm.fallback":
      return `llm fallback ${ev.payload.from} → ${ev.payload.to} (${ev.payload.reason})`;
    case "llm.error":
      return `llm error ${ev.payload.kind}: ${ev.payload.message}`;
    case "git.commit":
      return `commit ${ev.payload.sha.slice(0, 7)} ${ev.payload.message}`;
    case "git.merged":
      return `merged ${ev.taskId ?? ev.payload.taskId} → integrated ${ev.payload.integratedSha.slice(0, 7)}`;
    case "qa.run_completed":
      return `qa ${ev.payload.target} · ${ev.payload.passed} passed · ${ev.payload.failed} failed`;
    case "approval.requested":
      return `⚑ approval: ${ev.payload.title}`;
    case "approval.resolved":
      return `approval ${ev.payload.status}`;
    case "checkpoint.created":
      return `📍 checkpoint ${ev.payload.label}`;
    case "env.degraded":
      return `degraded mode ${ev.payload.mode}: ${ev.payload.reason}`;
    case "supervisor.alert":
      return `supervisor ${ev.payload.detector}: ${ev.payload.message}`;
    case "meeting.turn":
      return `${ev.payload.stance ? `[${ev.payload.stance}] ` : ""}${ev.payload.text}`;
    case "meeting.decision":
      return `decision: ${ev.payload.question} → ${ev.payload.decision}`;
    case "task.stage_changed":
      return `${ev.taskId} ${ev.payload.from} → ${ev.payload.to}`;
    case "ingest.progress":
      return `${ev.payload.step} ${ev.payload.done}/${ev.payload.total}`;
    default:
      return ev.type;
  }
}

export function eventActor(ev: AnyEvent): string {
  return ev.agentId ?? (ev.type.startsWith("env.") || ev.type.startsWith("supervisor.") ? "system" : "daemon");
}

/**
 * Integrated-branch health for the header (DESIGN §13 "integrated health always in the header area"): the latest
 * QA run on `integrated@…` wins; otherwise integrated only ever moves after a green candidate run, so it is gated.
 */
export function integratedHealth(
  events: readonly AnyEvent[],
  sha: string | null | undefined,
): { label: string; tone: "ok" | "danger" | "muted" } {
  if (!sha) return { label: "integrated —", tone: "muted" };
  const short = sha.slice(0, 7);
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type !== "qa.run_completed") continue;
    const p = e.payload as { target: string; passed: number; failed: number };
    if (!p.target.startsWith("integrated")) continue;
    return p.failed
      ? { label: `integrated ${short} ✕ ${p.failed} failing`, tone: "danger" }
      : { label: `integrated ${short} ✓ ${p.passed} passing`, tone: "ok" };
  }
  return { label: `integrated ${short} ✓ gated`, tone: "ok" };
}
