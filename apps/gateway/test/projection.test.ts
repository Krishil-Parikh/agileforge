// The pure projections: chat lines and question cards from the log, and ceremonies as replayable meetings.
import { expect, test } from "bun:test";
import type { ApprovalView } from "@agileforge/events";
import { meetingLogs } from "../src/standup/events.ts";
import { buildView } from "../src/standup/view.ts";
import { diffSnapshots } from "../src/workspace/diff.ts";
import { ProjectFeed, TERMINAL_LINES } from "../src/workspace/feed.ts";
import { linkNotes } from "../src/workspace/memory.ts";
import { buildMessages } from "../src/workspace/messages.ts";
import { approvalMessages, gateMessages } from "../src/workspace/questions.ts";
import type { Sources } from "../src/workspace/sources.ts";
import { parseStandup, readableTurn } from "../src/workspace/text.ts";
import { type WireSnapshot, wireMeetId } from "../src/workspace/wire.ts";
import { ev } from "./fake-daemon.ts";

const seats = [
  { id: "sm-01", name: "Scrum Master", role: "scrum_master", skill: null },
  { id: "dev-01", name: "Dev One", role: "developer", skill: "api" },
];
const STANDUP =
  "# Standup — sprint 1 · #1\n\n_x_\n\n### Dev One\n**Done**\n- (none)\n\n**Doing**\n- T-1 parser\n\n**Blockers**\n- waiting on schema\n";

test("terminal: deltas join into lines, and it stays bounded", () => {
  const f = new ProjectFeed();
  for (const text of ["Let me ", "look.\nThen", " act"]) f.add(ev("agent.text_delta", { text }, "dev-01"));
  expect(f.terminalOf("dev-01").map((l) => l.slice(9))).toEqual(["> Let me look.", "> Then act"]);
  for (let i = 0; i < 500; i++) f.add(ev("tool.started", { callId: "c", tool: "read", argsSummary: `${i}` }, "dev-01"));
  expect(f.terminalOf("dev-01")).toHaveLength(TERMINAL_LINES);
});

test("text: brief, clustering JSON and standups become readable", () => {
  expect(readableTurn("## Kickoff brief — x\nYou are Dev…\n## Problem statement\nBuild it\n## Rules\nno", 0)).toBe(
    "Kickoff brief\n\nBuild it",
  );
  expect(readableTurn("# Standup — sprint 1 · #1\n### Dev One\n**Done**\n- T-001\n\n### QA\nno_update", 0)).toBe(
    "Dev One: Done: T-001\nQA: Nothing to report.",
  );
  expect(readableTurn('{"decisions":[{"decision":"Use bun"}],"summary":"Settled."}', 3)).toBe("Settled.");
  expect(readableTurn('{"questions":[{"id":"q1","question":"Which db?","options":["a"]}],"agreed":["bun"]}', 2)).toBe(
    "Already agreed: bun\n\nOpen questions:\n- Which db?",
  );
  expect(parseStandup(STANDUP)).toEqual([
    { name: "Dev One", done: [], doing: ["T-1 parser"], blockers: ["waiting on schema"] },
  ]);
  expect(wireMeetId("standup-2-3")).toBe("s2-standup-3");
});

test("gates: the team and the documents ask once and are answered by the phase change", () => {
  const wait = { reason: "approve the proposed team (4 agents)", hint: "" };
  const phase = (from: string, to: string) => ev("project.phase_changed", { from, to });
  const m = gateMessages([
    phase("ingesting", "team_forming"),
    ev("project.waiting", wait),
    ev("project.waiting", wait),
    phase("team_forming", "kickoff"),
    phase("docs_draft", "sme_review"),
    phase("sme_review", "docs_draft"),
    phase("docs_draft", "sme_review"),
  ]).map((x) => x.message);
  expect(m.map((x) => [x.kind, x.question?.kind ?? x.text])).toEqual([
    ["question", "approval"],
    ["answer", "Approve"],
    ["question", "documents"],
    ["answer", "Changes requested"],
    ["question", "documents"],
  ]);
  expect(m[1]!.answersQuestion).toBe(m[0]!.question!.id);
});

const plan = (status: string) =>
  ({
    id: "a1",
    kind: "sprint_plan",
    title: "Sprint 1 plan",
    agentId: null,
    status,
    payload: { why: "go" },
    response: null,
    createdAt: 5,
    resolvedAt: status === "pending" ? null : 9,
    blocking: true,
  }) as ApprovalView;

test("approvals: a card while pending, plus an answer once decided", () => {
  expect(approvalMessages([plan("pending")], () => "x")).toHaveLength(1);
  expect(approvalMessages([plan("approved")], () => "x")[1]!.message).toMatchObject({
    answersQuestion: "a1",
    text: "Approve",
  });
});

test("standup: a stream only ever grows, and its state follows it", () => {
  const story = [
    ev("meeting.started", { meetingId: "standup-1-1", kind: "standup", participants: ["sm-01", "dev-01"] }),
    ev("meeting.turn", { meetingId: "standup-1-1", round: 1, text: STANDUP }, "sm-01"),
    ev("meeting.ended", { meetingId: "standup-1-1", summaryPath: "s.md" }),
    ev("approval.requested", { approvalId: "a1", kind: "sprint_plan", title: "Sprint 1 plan", blocking: true }),
  ];
  const logs = (n: number, status = "pending") =>
    meetingLogs({ workspaceId: "w", story: story.slice(0, n), approvals: [plan(status)], seats });
  const early = logs(2)[0]!.events;
  const full = logs(4);
  expect(full[0]!.events.slice(0, early.length)).toEqual(early);
  expect(full[0]!.events.map((e) => e.sequence_number)).toEqual(full[0]!.events.map((_, i) => i + 1));

  const { view } = buildView(full[0]!, { autopilot: false });
  expect(view).toMatchObject({ status: "completed", title: "Standup — sprint 1, #1" });
  expect(view.action_items[0]).toMatchObject({ owner_id: "agent-dev-01", description: "T-1 parser" });
  expect(view.risks[0]).toMatchObject({ text: "waiting on schema" });

  const waiting = buildView(full[1]!, { autopilot: false }).view;
  expect(waiting.status).toBe("awaiting_approval");
  expect(waiting.participants[0]).toMatchObject({ display_name: "You", needs_sme: true });
  expect(buildView(full[0]!, { at: 5, autopilot: false }).view.last_sequence).toBe(5);

  story.push(ev("approval.resolved", { approvalId: "a1", status: "approved" }));
  expect(buildView(logs(5, "approved")[1]!, { autopilot: false }).view).toMatchObject({
    status: "completed",
    approvals_open: [],
  });
});

test("diff: changes only; something that vanished asks for a reset", () => {
  const s = (ids: string[]) =>
    ({
      phaseId: "build",
      metrics: {},
      agents: ids.map((id) => ({ id })),
      messages: [],
      skills: [],
      artifacts: [],
      meets: [],
      sprints: [],
      edges: [],
    }) as unknown as WireSnapshot;
  expect(diffSnapshots(s(["a"]), s(["a"]))).toEqual([]);
  expect(diffSnapshots(s(["a"]), s(["a", "b"]))).toEqual([{ type: "agent.updated", payload: { id: "b" } }]);
  expect(diffSnapshots(s(["a", "b"]), s(["a"]))).toBeNull();
  const asks = (text: string) =>
    ({ ...s([]), messages: [{ id: "q-1", text, question: { id: "1" } }] }) as unknown as WireSnapshot;
  expect(diffSnapshots(asks("1 task"), asks("2 tasks"))).toMatchObject([{ type: "message.created" }]);
});

test("memory: wiki links and folders connect notes, each pair once", () => {
  const e = linkNotes([
    { path: "decisions/0001.md", body: "see [[hot]] and [x](../hot.md)" },
    { path: "decisions/0002.md", body: "" },
    { path: "hot.md", body: "[[0001]]" },
  ]);
  expect(e.map((x) => [x.source, x.relation, x.target])).toEqual([
    ["decisions/0001.md", "links to", "hot.md"],
    ["decisions/0002.md", "same folder", "decisions/0001.md"],
  ]);
});

test("documents: each finished writing step is told, other model calls are not", () => {
  const f = new ProjectFeed();
  const usage = (purpose: string) =>
    ev("llm.usage", {
      provider: "p",
      model: "m",
      purpose,
      inputTokens: 1,
      cachedInputTokens: 0,
      outputTokens: 1,
      costUsd: 0,
    });
  for (const p of ["critique", "doc-prd", "doc-prd:retry", "doc-mermaid-fix:DESIGN.md"]) f.add(usage(p));
  const src = { feed: f, approvals: [], overview: {}, state: { agents: [], tasks: [] } } as unknown as Sources;
  expect(buildMessages(src).map((m) => m.message.text)).toEqual([
    "The first draft of the PRD is written.",
    "The PRD was missing something and is rewritten.",
    "Repaired a diagram in the documents.",
  ]);
});
