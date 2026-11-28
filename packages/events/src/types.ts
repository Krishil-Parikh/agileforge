// Event catalogue (TA §25.1). Every event has a type, optional agent/task attribution and a typed payload.
// The TUI depends only on these types plus the daemon HTTP API (TA §6.3 note).

export interface EventPayloads {
  // project.*
  "project.created": { name: string; sourceType: string };
  "project.phase_changed": { from: string; to: string };
  "project.paused": { reason?: string };
  "project.resumed": Record<string, never>;
  "project.forked": { fromCheckpointId: string; newTimelineId: string };
  "project.completed": { integratedSha: string };
  /** The lifecycle is stopped on a decision only the SME can make (live run: nothing said so, the run "did not work"). */
  "project.waiting": { reason: string; hint: string };
  /** A lifecycle phase threw; it is retried a few times before the run waits for the SME. */
  "project.error": { phase: string; message: string; attempt: number; willRetry: boolean };
  // agent.*
  "agent.spawned": { role: string; displayName: string; pid?: number };
  "agent.status_changed": { from: string; to: string };
  "agent.mode_changed": { from: string; to: string; reason?: string };
  "agent.message": { from: string; to: string; body: string; kind?: string; contextId?: string };
  "agent.thinking_summary": { text: string };
  "agent.text_delta": { text: string };
  "agent.crashed": { exitCode: number | null; signal?: string | null; error?: string };
  "agent.restarted": { fromLeafId?: string | null };
  // llm.*
  "llm.request": { profile?: string; provider: string; model: string; purpose: string };
  "llm.stream_delta": { text: string };
  "llm.usage": {
    provider: string;
    model: string;
    profile?: string;
    purpose: string;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    costUsd: number;
  };
  "llm.fallback": { profile: string; from: string; to: string; reason: string };
  "llm.error": { provider: string; kind: string; message: string };
  // tool.*
  "tool.started": { callId: string; tool: string; argsSummary: string };
  "tool.output": { callId: string; chunk: string; stream: "stdout" | "stderr" };
  "tool.completed": { callId: string; tool: string; ok: boolean; summary: string; durationMs: number };
  "tool.denied": { callId: string; tool: string; reason: string };
  "tool.outcome_unknown": { callId: string; tool: string };
  // file.*
  "file.changed": { path: string; diff: string; added: number; removed: number; callId?: string };
  // git.*
  "git.commit": { sha: string; branch: string; message: string };
  "git.merge_requested": { taskId: string; headSha: string };
  "git.conflict": { taskId: string; files: string[] };
  "git.merged": { taskId: string; integratedSha: string };
  "git.rebased": { branch: string; onto: string };
  "git.worktree_created": { path: string; branch: string; baseSha: string };
  // meeting.*
  "meeting.started": { meetingId: string; kind: string; participants: string[] };
  "meeting.turn": {
    meetingId: string;
    round: number;
    question?: string;
    stance?: string;
    text: string;
    evidence?: string[];
    /** Citations that did not resolve to anything in the project. */
    unverified?: string[];
  };
  "meeting.decision": {
    meetingId: string;
    question: string;
    decision: string;
    confidence: number;
    rationale: string;
  };
  "meeting.deadlock": { meetingId: string; question: string; options: string[] };
  "meeting.ended": { meetingId: string; summaryPath?: string };
  // contract.*
  "contract.proposed": { contractId: string; name: string; version: number };
  "contract.agreed": { contractId: string; name: string; version: number };
  "contract.broken": { contractId: string; name: string; reason: string };
  "contract.verified": { contractId: string; name: string; sha: string };
  // qa.*
  "qa.run_started": { runId: string; target: string };
  "qa.test_result": {
    runId: string;
    testId: string;
    status: "passed" | "failed" | "skipped" | "flaky";
    message?: string;
  };
  "qa.run_completed": { runId: string; target: string; passed: number; failed: number; durationMs: number };
  // approval.*
  "approval.requested": { approvalId: string; kind: string; title: string; blocking: boolean };
  "approval.resolved": { approvalId: string; status: string };
  // checkpoint.*
  "checkpoint.created": { checkpointId: string; kind: string; label: string };
  "checkpoint.restored": { checkpointId: string; timelineId: string };
  // env.*
  "env.scan_completed": { ok: number; missing: number; optional: number };
  "env.missing": { tool: string; neededBy: string[] };
  "env.installed": { tool: string; version?: string };
  "env.degraded": { mode: string; reason: string };
  // supervisor.* / cost.*
  "supervisor.alert": {
    detector: string;
    severity: "info" | "warn" | "critical";
    message: string;
    action?: string;
  };
  "cost.budget_warning": { scope: string; spentUsd: number; budgetUsd: number };
  "cost.budget_exceeded": { scope: string; spentUsd: number; budgetUsd: number };
  // lifecycle helpers used by phase runners
  "ingest.progress": { step: string; done: number; total: number; detail?: string };
  "ingest.completed": { nodes: number; edges: number; chunks: number; datasets: number };
  "doc.generated": { kind: string; version: number; path: string };
  "task.stage_changed": { from: string; to: string; reason?: string };
}

export type EventType = keyof EventPayloads;

export interface EventInput<T extends EventType = EventType> {
  type: T;
  agentId?: string | null;
  taskId?: string | null;
  payload: EventPayloads[T];
}

export interface AgileEvent<T extends EventType = EventType> extends EventInput<T> {
  seq: number;
  projectId: string;
  timelineId: string;
  ts: number;
}

/** Discriminated union over all event types; narrow on `.type`. */
export type AnyEvent = { [T in EventType]: AgileEvent<T> }[EventType];

export const EVENT_FAMILIES = [
  "project",
  "agent",
  "llm",
  "tool",
  "file",
  "git",
  "meeting",
  "contract",
  "qa",
  "approval",
  "checkpoint",
  "env",
  "supervisor",
  "cost",
  "ingest",
  "doc",
  "task",
] as const;
