// A sprint-in-progress fixture (P12-13): the /state snapshot plus the event log the daemon streams after it, in
// the exact event shapes of packages/events. Every screen test folds these through the reducer and renders.
import type { AnyEvent, ProjectState } from "@agileforge/events";

export const SNAPSHOT = {
  project: {
    id: "p1",
    name: "commerce-insights",
    phase: "sprint_active",
    badge: "RUNNING",
    paused: false,
    lastActivity: 1,
    spentUsd: 2.5,
    budgetUsd: 40,
    needsRecovery: false,
    pendingApprovals: 0,
    complexityScore: 5,
    problemStatement: "orders analytics",
    repoPath: "/x",
    sourceType: "greenfield",
    timelineId: "t1",
    degradedModes: [],
    integratedSha: "abc1234",
    sprint: { id: "spr-01", number: 1, goal: "orders", status: "active" },
  },
  agents: [
    ["dev-be-01", "developer", "backend"],
    ["dev-fe-01", "developer", "frontend"],
    ["qa-01", "qa", null],
  ].map(([id, role, lane]) => ({
    id,
    role,
    displayName: id,
    lane,
    mode: "development",
    status: "working",
    modelProfile: "dev",
    skills: [],
    taskId: id === "dev-be-01" ? "T-002" : null,
    worktreePath: `/wt/${id}`,
    doing: "",
    contextPct: 10,
    tokensIn: 0,
    tokensCached: 0,
    tokensOut: 0,
    costUsd: 0,
  })),
  tasks: [
    ["T-001", "schema", "done", "dev-be-01", []],
    ["T-002", "create order api", "working", "dev-be-01", ["T-001"]],
    ["T-003", "orders page", "ready", "dev-fe-01", ["T-002"]],
  ].map(([id, title, stage, who, deps]) => ({
    id,
    title,
    lane: who === "dev-fe-01" ? "frontend" : "backend",
    stage,
    sprintId: "spr-01",
    assignedAgentId: who,
    branch: `af/${id}`,
    mergeSha: stage === "done" ? "a1" : null,
    attempts: 1,
    dependsOn: deps,
    spec: { acceptance: [`${title} works`] },
  })),
  approvals: [],
  checkpoints: [
    {
      id: "ckpt_01",
      timelineId: "t1",
      parentId: null,
      kind: "phase",
      label: "after kickoff",
      eventSeq: 5,
      integratedSha: "abc1234",
      createdAt: 1,
    },
  ],
  leases: [],
  contracts: [],
  lastSeq: 10,
} as unknown as ProjectState;

let seq = 10;
const ev = (type: string, payload: object, agentId: string | null = "dev-be-01", taskId: string | null = "T-002") =>
  ({
    type,
    payload,
    seq: ++seq,
    ts: 1_000 + seq * 100,
    projectId: "p1",
    timelineId: "t1",
    agentId,
    taskId,
  }) as unknown as AnyEvent;

const DIFF =
  "--- a/api/orders.py\n+++ b/api/orders.py\n@@ -1,2 +1,3 @@\n def create():\n-    pass\n+    return 201\n+# orders\n";

export const EVENTS: AnyEvent[] = [
  ev("agent.message", { from: "you", to: "dev-be-01", body: "use the v2 schema", kind: "steer" }),
  ev("tool.started", { callId: "c1", tool: "read", argsSummary: "api/orders.py" }),
  ev("tool.completed", { callId: "c1", tool: "read", ok: true, summary: "40 lines", durationMs: 12 }),
  ev("tool.started", { callId: "c2", tool: "edit", argsSummary: "api/orders.py" }),
  ev("file.changed", { path: "api/orders.py", diff: DIFF, added: 2, removed: 1, callId: "c2" }),
  ev("tool.completed", { callId: "c2", tool: "edit", ok: true, summary: "+2 −1", durationMs: 30 }),
  ev("tool.started", { callId: "c3", tool: "run_tests", argsSummary: "pytest -q" }),
  ev("llm.usage", {
    provider: "ollama",
    model: "qwen",
    profile: "dev",
    purpose: "agent_turn",
    inputTokens: 1200,
    cachedInputTokens: 400,
    outputTokens: 150,
    costUsd: 0.25,
  }),
  ev("agent.mode_changed", { from: "development", to: "debugging", reason: "tests failing" }),
  ev("task.stage_changed", { from: "ready", to: "working" }, "dev-fe-01", "T-003"),
  ev("agent.status_changed", { from: "working", to: "error", reason: "worker exited 137" }, "qa-01", null),
  ev(
    "approval.requested",
    { approvalId: "apr_1", kind: "install", title: "install docker", blocking: true },
    null,
    null,
  ),
];
