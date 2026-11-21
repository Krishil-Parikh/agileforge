import { expect, test } from "bun:test";
import type { AnyEvent, ProjectState } from "@agileforge/events";
import { parseMessageLine, tokenize } from "../src/keys/commands.ts";
import { DEFAULT_KEYS, keyId, resolveKey } from "../src/keys/keymap.ts";
import { emptyState, fromSnapshot, reduceAll } from "../src/store/project-store.ts";
import { describe as describeEv, tasksByStage } from "../src/store/selectors.ts";

let seq = 0;
const ev = (type: string, payload: unknown, extra: Partial<AnyEvent> = {}): AnyEvent =>
  ({
    seq: ++seq,
    projectId: "p",
    timelineId: "tl",
    ts: 1000 + seq,
    type,
    payload,
    agentId: null,
    taskId: null,
    ...extra,
  }) as AnyEvent;

const snapshot = (): ProjectState => ({
  project: {
    id: "p",
    name: "demo",
    phase: "sprint_active",
    paused: false,
    badge: "RUNNING",
    lastActivity: 0,
    spentUsd: 1,
    budgetUsd: 40,
    needsRecovery: false,
    pendingApprovals: 0,
    problemStatement: "",
    repoPath: "",
    sourceType: "greenfield",
    timelineId: "tl",
    degradedModes: [],
    complexityScore: null,
    integratedSha: null,
    sprint: null,
  },
  agents: [
    {
      id: "dev-be-01",
      role: "developer",
      displayName: "Dev BE",
      lane: "backend",
      mode: "development",
      status: "working",
      modelProfile: "dev",
      skills: [],
      taskId: "T-1",
      worktreePath: null,
      doing: null,
      contextPct: 0,
      tokensIn: 0,
      tokensCached: 0,
      tokensOut: 0,
      costUsd: 0,
    },
  ],
  tasks: [
    {
      id: "T-1",
      title: "a",
      lane: "backend",
      stage: "working",
      sprintId: null,
      assignedAgentId: "dev-be-01",
      branch: null,
      mergeSha: null,
      attempts: 0,
      dependsOn: [],
      spec: {},
    },
    {
      id: "T-2",
      title: "b",
      lane: null,
      stage: "working_queued",
      sprintId: null,
      assignedAgentId: null,
      branch: null,
      mergeSha: null,
      attempts: 0,
      dependsOn: ["T-1"],
      spec: {},
    },
  ],
  approvals: [],
  checkpoints: [],
  lastSeq: 0,
});

test("reducer: tool rows, diffs, usage, mode, stage, approvals", () => {
  seq = 0;
  const s0 = fromSnapshot(snapshot());
  const s = reduceAll(s0, [
    ev("tool.started", { callId: "c1", tool: "edit", argsSummary: "api/orders.ts" }, { agentId: "dev-be-01" }),
    ev(
      "file.changed",
      { path: "api/orders.ts", diff: "--- a\n+++ b\n@@\n+x", added: 1, removed: 0, callId: "c1" },
      { agentId: "dev-be-01", taskId: "T-1" },
    ),
    ev(
      "tool.completed",
      { callId: "c1", tool: "edit", ok: true, summary: "+1 −0", durationMs: 12 },
      { agentId: "dev-be-01" },
    ),
    ev(
      "llm.usage",
      {
        provider: "ollama",
        model: "qwen3",
        purpose: "turn",
        inputTokens: 100,
        cachedInputTokens: 10,
        outputTokens: 20,
        costUsd: 0.5,
      },
      { agentId: "dev-be-01" },
    ),
    ev("agent.mode_changed", { from: "development", to: "debugging" }, { agentId: "dev-be-01" }),
    ev("task.stage_changed", { from: "working_queued", to: "working" }, { taskId: "T-2" }),
    ev("approval.requested", { approvalId: "ap1", kind: "env_install", title: "Install docker", blocking: true }),
  ]);
  expect(s.tools.get("c1")).toMatchObject({ ok: true, durationMs: 12 });
  expect(s.diffs[0]).toMatchObject({ path: "api/orders.ts", added: 1, agentId: "dev-be-01" });
  expect(s.snapshot!.agents[0]).toMatchObject({
    mode: "debugging",
    tokensIn: 100,
    costUsd: 0.5,
    doing: "edit api/orders.ts",
  });
  expect(s.snapshot!.project.spentUsd).toBe(1.5);
  expect(tasksByStage(s).working).toEqual(["T-1", "T-2"]);
  expect(s.snapshot!.project.pendingApprovals).toBe(1);
  const resolved = reduceAll(s, [ev("approval.resolved", { approvalId: "ap1", status: "approved" })]);
  expect(resolved.snapshot!.project.pendingApprovals).toBe(0);
  expect(resolved.lastSeq).toBe(8);
});

test("reducer is idempotent across reconnect replays", () => {
  seq = 0;
  const evs = [ev("project.paused", {}), ev("project.resumed", {})];
  const once = reduceAll(fromSnapshot(snapshot()), evs);
  const twice = reduceAll(once, evs);
  expect(twice.events.length).toBe(once.events.length);
  expect(twice.lastSeq).toBe(2);
});

test("phase changes and checkpoints mark the snapshot stale for refetch", () => {
  seq = 0;
  const s = reduceAll(fromSnapshot(snapshot()), [ev("project.phase_changed", { from: "a", to: "b" })]);
  expect(s.stale).toBe(true);
  expect(emptyState().stale).toBe(false);
});

test("event descriptions for the live stream", () => {
  expect(describeEv(ev("file.changed", { path: "x.ts", diff: "", added: 38, removed: 4 }))).toBe("edit x.ts +38 −4");
});

test("keys: normalisation and input-focus suppression", () => {
  expect(keyId({ name: "p", ctrl: true })).toBe("ctrl+p");
  expect(keyId({ name: "e", shift: true })).toBe("E");
  expect(resolveKey({ name: "q" }, DEFAULT_KEYS, false)).toEqual({ kind: "quit" });
  expect(resolveKey({ name: "q" }, DEFAULT_KEYS, true)).toBeUndefined();
  expect(resolveKey({ name: "escape" }, DEFAULT_KEYS, true)).toEqual({ kind: "back" });
});

test("command bar parsing", () => {
  expect(tokenize('agent message dev-be-01 "check enum casing"')).toEqual([
    "agent",
    "message",
    "dev-be-01",
    "check enum casing",
  ]);
  expect(parseMessageLine(":dev-be-01 check enum casing")).toEqual({
    agentId: "dev-be-01",
    text: "check enum casing",
    followUp: false,
  });
  expect(parseMessageLine(":dev-be-01+ later please")).toMatchObject({ followUp: true });
});
