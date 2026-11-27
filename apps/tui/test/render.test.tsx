import { expect, test } from "bun:test";
import type { AnyEvent, DaemonClient } from "@agileforge/events";
import { testRender } from "@opentui/solid";
import { createApp } from "../src/app.ts";
import { AppShell, layoutFor } from "../src/layout/AppShell.tsx";
import { Board } from "../src/screens/Board.tsx";
import { DocumentStudio } from "../src/screens/DocumentStudio.tsx";
import { GitIntegration } from "../src/screens/GitIntegration.tsx";
import { Launcher } from "../src/screens/Launcher.tsx";
import { MeetingRoom } from "../src/screens/MeetingRoom.tsx";
import { checkpointFor, checkpointKindFor, Meetings } from "../src/screens/Meetings.tsx";
import { MissionControl } from "../src/screens/MissionControl.tsx";
import { QAScreen } from "../src/screens/QAScreen.tsx";
import { Roster } from "../src/screens/Roster.tsx";

const api = {
  endpoint: { url: "http://127.0.0.1:1", token: "t" },
  get: async (p: string) =>
    p === "/projects"
      ? [
          {
            id: "prj_1",
            name: "commerce-insights",
            phase: "sprint_active",
            paused: false,
            badge: "RUNNING",
            lastActivity: Date.now(),
            spentUsd: 3.2,
            budgetUsd: 40,
            needsRecovery: true,
            recoverySummary: "2 tool calls with unknown outcome",
            pendingApprovals: 2,
          },
        ]
      : {},
} as unknown as DaemonClient;

test("launcher renders projects and the recovery attention box", async () => {
  const app = createApp(api, () => {});
  const t = await testRender(() => <Launcher app={app} />, { width: 140, height: 30 });
  await Bun.sleep(20);
  await t.renderOnce();
  const frame = t.captureCharFrame();
  t.renderer.destroy();
  expect(frame).toContain("commerce-insights");
  expect(frame).toContain("Attention");
  expect(frame).toContain("recovery required");
});

test("responsive breakpoints follow design §11", () => {
  expect(layoutFor(170, 46)).toMatchObject({ inspector: 44, eventRows: 5, navCompact: false });
  expect(layoutFor(130, 36)).toMatchObject({ inspector: 0, eventRows: 2 });
  expect(layoutFor(110, 30)).toMatchObject({ navCompact: true, eventRows: 0 });
  expect(layoutFor(90, 30).tooSmall).toBe(true);
  expect(AppShell).toBeDefined();
});

test("diff parsing keeps line numbers and hunk anchors", async () => {
  const { parseUnified, hunkStarts } = await import("../src/components/DiffView.tsx");
  const lines = parseUnified("--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n");
  expect(lines.map((l) => l.kind)).toEqual(["file", "file", "hunk", "ctx", "del", "add"]);
  expect(lines[5]).toMatchObject({ newNo: 2 });
  expect(hunkStarts(lines)).toEqual([2]);
});

test("approvals sort pending first, newest first", async () => {
  const { sortApprovals } = await import("../src/screens/Approvals.tsx");
  const mk = (id: string, status: string, createdAt: number) => ({
    id,
    status,
    createdAt,
    kind: "x",
    title: id,
    agentId: null,
    payload: {},
    response: null,
    resolvedAt: null,
    blocking: false,
  });
  expect(
    sortApprovals([mk("a", "approved", 3), mk("b", "pending", 1), mk("c", "pending", 2)]).map((x) => x.id),
  ).toEqual(["c", "b", "a"]);
});

test("timeline groups the current timeline apart from forks", async () => {
  const { groupTimelines } = await import("../src/screens/Timeline.tsx");
  const c = (id: string, tl: string, t: number) => ({
    id,
    timelineId: tl,
    parentId: null,
    kind: "manual",
    label: id,
    eventSeq: t,
    integratedSha: "abc",
    createdAt: t,
  });
  const g = groupTimelines([c("a", "tl1", 1), c("b", "tl1", 2), c("x", "tl2", 3)], "tl2");
  expect(Object.keys(g.forks)).toEqual(["tl1"]);
});

test("wizard: source parsing, step validation, file split", async () => {
  const { parseSource, stepError, splitFiles, emptyDraft } = await import("../src/screens/Wizard.tsx");
  expect(parseSource("")).toEqual({ type: "greenfield" });
  expect(parseSource("https://github.com/a/b")).toEqual({ type: "github_url", url: "https://github.com/a/b" });
  expect(parseSource(".", true)).toMatchObject({ type: "local_dir", mode: "in_place" });
  expect(stepError(0, emptyDraft())).toContain("name");
  expect(stepError(2, { ...emptyDraft(), source: "/definitely/not/here" })).toContain("not a folder");
  const f = splitFiles("package.json, x.csv, missing.pdf");
  expect(f.documents.some((d) => d.endsWith("package.json"))).toBe(true);
  expect(f.missing.some((m) => m.endsWith("missing.pdf"))).toBe(true);
});

test("ingestion: progress folds per stage; graph layout caps nodes; memory tree marks private folders", async () => {
  const { stageProgress } = await import("../src/screens/Ingestion.tsx");
  const ev = (step: string, done: number) =>
    ({ type: "ingest.progress", payload: { step, done, total: 100 } }) as never;
  expect(stageProgress([ev("graph", 10), ev("graph", 100), ev("stack", 50)])).toEqual({
    graph: { pct: 100 },
    stack: { pct: 50 },
  });
  const { layered } = await import("../src/components/GraphView.tsx");
  const n = (i: number, dir: "in" | "out") => ({
    node: { id: `n${i}`, label: `n${i}`, kind: "function" },
    via: "calls",
    dir,
    depth: 1,
  });
  const l = layered([
    ...Array.from({ length: 15 }, (_, i) => n(i, "in")),
    ...Array.from({ length: 15 }, (_, i) => n(i + 15, "out")),
  ]);
  expect(l.left.length + l.right.length).toBe(19);
  expect(l.hidden).toBe(11);
  const { treeRows } = await import("../src/screens/Memory.tsx");
  const rows = treeRows({
    notes: [
      { path: "decisions/d.md", type: "decision", status: "superseded", title: "D" },
      { path: "hot.md", type: "hot", status: "active", title: "H" },
    ],
    private: [{ agentId: "dev-01", notes: 2 }],
  });
  expect(rows.map((r) => r.label)).toEqual([
    "▾ decisions/",
    "  d.md (superseded)",
    "hot.md",
    "🔒 private/dev-01/ (2 notes)",
  ]);
});

test("roster: lane/profile cycling, signal bars, and the screen renders the proposal", async () => {
  const { nextIn, signalRows } = await import("../src/screens/Roster.tsx");
  expect(nextIn(["fullstack", "frontend", "backend"], "fullstack")).toBe("frontend");
  expect(nextIn(["fullstack", "frontend", "backend"], "backend")).toBe("fullstack");
  expect(nextIn(["dev", "architect"], null)).toBe("dev");
  expect(
    signalRows({
      layers: { value: "3", norm: 0.6, weight: 0.25, points: 1.5 },
      noise: { value: "x", norm: 1, weight: 0, points: 0 },
    }),
  ).toEqual([{ name: "layers", part: { value: "3", norm: 0.6, weight: 0.25, points: 1.5 } }]);

  const teamApi = {
    endpoint: { url: "http://127.0.0.1:1", token: "t" },
    get: async (path: string) => {
      if (path.startsWith("/projects/p1/team"))
        return {
          complexity: {
            score: 6.5,
            parts: {
              layers: { value: "ui,api,db", norm: 0.6, weight: 0.25, points: 1.5 },
              coupling: { value: "0.42", norm: 0.42, weight: 0.2, points: 0.84 },
            },
          },
          roster: {
            developers: 2,
            maxParallel: 1,
            couplingNote: "coupling 42% — running sequentially",
            seats: [
              {
                id: "sm-01",
                role: "scrum_master",
                displayName: "SM",
                lane: null,
                modelProfile: "cheap",
                skills: ["facilitation"],
              },
              {
                id: "dev-be-01",
                role: "developer",
                displayName: "Dev BE",
                lane: "backend",
                modelProfile: "dev",
                skills: ["backend-hono"],
              },
              {
                id: "arch-01",
                role: "architect",
                displayName: "Arch",
                lane: null,
                modelProfile: "architect",
                skills: [],
              },
            ],
          },
          approved: false,
          edits: [],
        };
      if (path.startsWith("/projects/p1/state"))
        return {
          project: { id: "p1", name: "demo", phase: "team_forming", complexityScore: 6.5 },
          agents: [],
          tasks: [],
          approvals: [],
          checkpoints: [],
          lastSeq: 0,
        };
      return {};
    },
    post: async () => ({}),
    follow: () => Promise.resolve(),
  } as unknown as DaemonClient;
  const app = createApp(teamApi, () => {});
  await app.openProject("p1");
  app.navigate("roster");
  const t = await testRender(() => <Roster app={app} />, { width: 150, height: 30 });
  await Bun.sleep(30);
  await t.renderOnce();
  const frame = t.captureCharFrame();
  t.renderer.destroy();
  expect(frame).toContain("6.5/10");
  expect(frame).toContain("dev-be-01");
  expect(frame).toContain("backend-hono");
  expect(frame).toContain("coupling 42%");
  expect(frame).toContain("PROPOSED");
});

test("meeting room: agenda marks from decision/deadlock order and turn folding", async () => {
  const { agendaFrom, meetingState, transcriptLines } = await import("../src/screens/MeetingRoom.tsx");
  const cluster = {
    key: "2/cluster/sm-01",
    round: 2,
    speaker: "sm-01",
    text: JSON.stringify({ questions: [{ id: "q1", question: "Which DB?", options: ["pg", "sqlite"] }], agreed: [] }),
    evidence: [],
    ts: 1,
  };
  const dec = {
    type: "meeting.decision",
    payload: { meetingId: "kickoff", question: "q1", decision: "pg", confidence: 0.9, rationale: "" },
  } as never;
  const dl = {
    type: "meeting.deadlock",
    payload: { meetingId: "kickoff", question: "q1", options: ["pg", "sqlite"] },
  } as never;
  const afterDl = meetingState([dec, dl]);
  expect(agendaFrom([cluster], afterDl.decisions, afterDl.deadlocked).map((q) => q.mark)).toEqual(["?"]);
  const afterDec = meetingState([dl, dec]);
  expect(agendaFrom([cluster], afterDec.decisions, afterDec.deadlocked)[0]?.mark).toBe("✓");
  expect(meetingState([{ type: "meeting.ended", payload: { meetingId: "kickoff" } }] as never).ended).toBe(true);
  expect(
    transcriptLines([
      { key: "k", round: 1, speaker: "dev-1", stance: "B", evidence: ["file:a.ts", "memory:m1"], text: "x", ts: 0 },
      { key: "k2", round: 1, speaker: "sme", text: "y", evidence: [], ts: 1 },
    ]),
  ).toEqual(["dev-1 [B] (file:a.ts, memory:m1)", "sme"]);
});

test("meeting room renders turns, agenda and participants from the API + stream", async () => {
  const meetingApi = {
    endpoint: { url: "http://127.0.0.1:1", token: "t" },
    get: async (path: string) => {
      if (path.endsWith("/meetings/kickoff"))
        return {
          id: "kickoff",
          kind: "kickoff",
          status: "running",
          participants: ["sm-01", "dev-1"],
          turns: [
            { key: "0/brief/sm-01", round: 0, speaker: "sm-01", text: "## Kickoff brief", evidence: [], ts: 1 },
            {
              key: "1/-/dev-1",
              round: 1,
              speaker: "dev-1",
              stance: "B",
              text: "postgres everywhere",
              evidence: ["file:db.ts"],
              ts: 2,
            },
            {
              key: "2/cluster/sm-01",
              round: 2,
              speaker: "sm-01",
              text: JSON.stringify({
                questions: [{ id: "q1", question: "Which DB?", options: ["postgres", "sqlite"] }],
                agreed: [],
              }),
              evidence: [],
              ts: 3,
            },
          ],
        };
      if (path.endsWith("/state"))
        return {
          project: { id: "p1", name: "demo", phase: "kickoff", complexityScore: 4 },
          agents: [],
          tasks: [],
          approvals: [],
          checkpoints: [],
          lastSeq: 0,
        };
      return {};
    },
    post: async () => ({}),
    follow: () => Promise.resolve(),
  } as unknown as DaemonClient;
  const app = createApp(meetingApi, () => {});
  await app.openProject("p1");
  const t = await testRender(() => <MeetingRoom app={app} />, { width: 150, height: 30 });
  await Bun.sleep(30);
  await t.renderOnce();
  const frame = t.captureCharFrame();
  t.renderer.destroy();
  expect(frame).toContain("postgres everywhere");
  expect(frame).toContain("(file:db.ts)");
  expect(frame).toContain("Which DB?");
  expect(frame).toContain("dev-1");
  expect(frame).toContain("LIVE");
});

test("document studio: rows, section targeting, ticks, and the frame", async () => {
  const { renderRows, sectionAt, mermaidTicks } = await import("../src/screens/DocumentStudio.tsx");
  const view = {
    kind: "PRD" as const,
    content: "# PRD\n## Goals\ngrow\n### REQ-001 exists\n```mermaid\nflowchart LR\nA-->B\n```\n",
    version: 2,
    approved: false,
    sections: ["Goals"],
    comments: [{ id: "rc-1", section: "goals", text: "quantify", resolved: false }],
    consistency: [{ detail: "REQ-002 missing" }],
    mermaid: { standard: "structural", problems: [] },
  };
  const rows = renderRows(view);
  expect(rows.filter((r) => r.req).map((r) => r.req)).toEqual(["REQ-001"]);
  expect(rows.some((r) => r.kind === "comment" && r.text.includes("quantify"))).toBe(true);
  expect(rows.at(-1)!.text).toContain("REQ-002 missing");
  expect(sectionAt(rows, 2)).toBe("Goals");
  expect(mermaidTicks(view)).toBe("1/1 ✓");

  const studioApi = {
    endpoint: { url: "http://127.0.0.1:1", token: "t" },
    get: async (path: string) => {
      if (path.includes("/documents/"))
        return {
          kind: "PRD",
          content:
            "# PRD\n## Requirements\n### REQ-001: Place order\nacceptance: ok\n```mermaid\nflowchart LR\nUser-->App\n```\n",
          version: 3,
          approved: true,
          sections: ["Requirements"],
          comments: [],
          consistency: [],
          mermaid: { standard: "structural", problems: [] },
        };
      if (path.endsWith("/state"))
        return {
          project: { id: "p1", name: "demo", phase: "sme_review", complexityScore: 4 },
          agents: [],
          tasks: [],
          approvals: [],
          checkpoints: [],
          lastSeq: 0,
        };
      return {};
    },
    post: async () => ({}),
    follow: () => Promise.resolve(),
  } as unknown as DaemonClient;
  const app = createApp(studioApi, () => {});
  await app.openProject("p1");
  const t = await testRender(() => <DocumentStudio app={app} />, { width: 150, height: 30 });
  await Bun.sleep(30);
  await t.renderOnce();
  const frame = t.captureCharFrame();
  t.renderer.destroy();
  expect(frame).toContain("Place order");
  expect(frame).toContain("v3");
  expect(frame).toContain("APPROVED");
  expect(frame).toContain("1/1 ✓");
});

test("DagView layers cells by dependency depth", async () => {
  const { dagColumns, dagCell, dagLines } = await import("../src/components/DagView.ts");
  const nodes = [
    { id: "T-001", title: "schema", dependsOn: [], stage: "done" },
    { id: "T-002", title: "api", dependsOn: ["T-001"], stage: "working" },
    { id: "T-003", title: "ui", dependsOn: ["T-001"], stage: "working_queued" },
    { id: "T-004", title: "e2e", dependsOn: ["T-002", "T-003"], stage: "blocked" },
  ];
  expect(dagColumns(nodes).map((c) => c.map((x) => x.id))).toEqual([["T-001"], ["T-002", "T-003"], ["T-004"]]);
  expect(dagCell(nodes[0]!)).toBe("T-001 ✓ schema");
  const lines = dagLines(nodes);
  expect(lines[0]).toContain("T-001 ✓");
  expect(lines[0]).toContain("T-002 ▶");
  expect(lines[1]).toContain("T-003 ○");
  expect(lines.length).toBe(2);
});

test("mission control renders tiles, team, DAG rows and the inspector", async () => {
  const missionApi = {
    endpoint: { url: "http://127.0.0.1:1", token: "t" },
    get: async (path: string) => {
      if (path.endsWith("/state"))
        return {
          project: {
            id: "p1",
            name: "demo",
            phase: "sprint_active",
            badge: "RUNNING",
            paused: false,
            lastActivity: 1,
            spentUsd: 2.5,
            budgetUsd: 40,
            needsRecovery: false,
            pendingApprovals: 1,
            complexityScore: 5,
            problemStatement: "",
            repoPath: "/x",
            sourceType: "greenfield",
            timelineId: "t1",
            degradedModes: [],
            integratedSha: null,
            sprint: { id: "spr-01", number: 1, goal: "orders", status: "active" },
          },
          agents: [
            {
              id: "dev-fs-01",
              role: "developer",
              displayName: "Dev",
              lane: "backend",
              mode: "development",
              status: "working",
              modelProfile: "dev",
              skills: [],
              taskId: null,
              worktreePath: null,
              doing: "T-002",
              contextPct: 0,
              tokensIn: 100,
              tokensCached: 0,
              tokensOut: 50,
              costUsd: 0.1,
            },
          ],
          tasks: [
            {
              id: "T-001",
              title: "schema",
              lane: "backend",
              stage: "done",
              sprintId: "spr-01",
              assignedAgentId: "dev-fs-01",
              branch: "af/T-001",
              mergeSha: "a",
              attempts: 1,
              dependsOn: [],
              spec: { acceptance: ["migration applies"] },
            },
            {
              id: "T-002",
              title: "create order api",
              lane: "backend",
              stage: "working",
              sprintId: "spr-01",
              assignedAgentId: "dev-fs-01",
              branch: "af/T-002",
              mergeSha: null,
              attempts: 1,
              dependsOn: ["T-001"],
              spec: { acceptance: ["POST /orders 201"] },
            },
          ],
          approvals: [],
          checkpoints: [],
          lastSeq: 9,
        };
      return {};
    },
    post: async () => ({}),
    follow: () => Promise.resolve(),
  } as unknown as DaemonClient;
  const app = createApp(missionApi, () => {});
  await app.openProject("p1");
  const t = await testRender(() => <MissionControl app={app} />, { width: 170, height: 40 });
  await Bun.sleep(30);
  await t.renderOnce();
  const frame = t.captureCharFrame();
  t.renderer.destroy();
  expect(frame).toContain("1/2 done");
  expect(frame).toContain("T-001 ✓ schema");
  expect(frame).toContain("T-002 ▶ create order api");
  expect(frame).toContain("dev-fs-01");
  expect(frame).toContain("migration applies");
  expect(frame).toContain("Inspector");
});

test("sprint board: kanban columns, view cycle, and task actions", async () => {
  const boardApi = {
    endpoint: { url: "http://127.0.0.1:1", token: "t" },
    get: async (path: string) => {
      if (path.endsWith("/tasks"))
        return {
          sprintId: "spr-01",
          queue: { current: null, queue: [] },
          tasks: [
            {
              id: "T-001",
              title: "schema",
              lane: "backend",
              stage: "done",
              sprintId: "spr-01",
              assignedAgentId: "dev-1",
              branch: "af/T-001",
              mergeSha: "a",
              attempts: 1,
              dependsOn: [],
              spec: {},
            },
            {
              id: "T-002",
              title: "api",
              lane: "backend",
              stage: "working",
              sprintId: "spr-01",
              assignedAgentId: "dev-1",
              branch: "af/T-002",
              mergeSha: null,
              attempts: 1,
              dependsOn: ["T-001"],
              spec: {},
            },
            {
              id: "T-003",
              title: "ui",
              lane: "frontend",
              stage: "blocked",
              sprintId: "spr-01",
              assignedAgentId: null,
              branch: null,
              mergeSha: null,
              attempts: 2,
              dependsOn: [],
              spec: {},
            },
          ],
        };
      if (path.endsWith("/state"))
        return {
          project: {
            id: "p1",
            name: "demo",
            phase: "sprint_active",
            badge: "RUNNING",
            paused: false,
            lastActivity: 1,
            spentUsd: 1,
            budgetUsd: 40,
            needsRecovery: false,
            pendingApprovals: 0,
            complexityScore: 4,
            problemStatement: "",
            repoPath: "/x",
            sourceType: "greenfield",
            timelineId: "t1",
            degradedModes: [],
            integratedSha: null,
            sprint: null,
          },
          agents: [
            {
              id: "dev-1",
              role: "developer",
              displayName: "D1",
              lane: "backend",
              mode: "development",
              status: "working",
              modelProfile: "dev",
              skills: [],
              taskId: "T-002",
              worktreePath: null,
              doing: "x",
              contextPct: 0,
              tokensIn: 0,
              tokensCached: 0,
              tokensOut: 0,
              costUsd: 0,
            },
          ],
          tasks: [],
          approvals: [],
          checkpoints: [],
          lastSeq: 3,
        };
      return {};
    },
    post: async (_path: string, body: unknown) => {
      posted.push(body);
      return { ok: true };
    },
    follow: () => Promise.resolve(),
  } as unknown as DaemonClient;
  const posted: unknown[] = [];
  const app = createApp(boardApi, () => {});
  await app.openProject("p1");
  const t = await testRender(() => <Board app={app} />, { width: 170, height: 40 });
  await Bun.sleep(40);
  await t.renderOnce();
  const frame = t.captureCharFrame();
  t.renderer.destroy();
  expect(frame).toContain("kanban");
  expect(frame).toContain("T-002 api");
  expect(frame).toContain("blocked (1)");
  expect(frame).toContain("working (1)");
  expect(frame).toContain("T-001 schema");
  expect(frame).toContain("R reassign");
});

test("meetings screen: kind mapping, checkpoint pick, and the ceremony list frame", async () => {
  expect(checkpointKindFor("kickoff")).toBe("post_kickoff_debate");
  expect(checkpointKindFor("standup-1-2")).toBe("standup_complete");
  expect(checkpointKindFor("review-1")).toBe("sprint_review");
  const cks = [
    { id: "ck1", kind: "standup_complete", label: ".team-memory/sprints/sprint-01/standups/standup-1.md" },
    { id: "ck2", kind: "standup_complete", label: ".team-memory/sprints/sprint-01/standups/standup-2.md" },
  ];
  expect(checkpointFor({ id: "standup-1-2", kind: "standup", status: "closed", turns: 3 }, cks)?.id).toBe("ck2");
  expect(checkpointFor({ id: "standup-1-9", kind: "standup", status: "closed", turns: 1 }, cks)?.id).toBe("ck2");

  const meetingsApi = {
    endpoint: { url: "http://127.0.0.1:1", token: "t" },
    get: async (path: string) => {
      if (path.endsWith("/meetings"))
        return [
          { id: "kickoff", kind: "kickoff", status: "decided", turns: 11 },
          { id: "standup-1-1", kind: "standup", status: "closed", turns: 4 },
        ];
      if (path.includes("/meetings/"))
        return {
          turns: [
            {
              key: "1/summary/sm-01",
              round: 1,
              speaker: "sm-01",
              text: "# Standup — sprint 1 · #1 done: T-001",
              evidence: [],
              ts: 2,
            },
          ],
        };
      if (path.endsWith("/state"))
        return {
          project: {
            id: "p1",
            name: "demo",
            phase: "sprint_active",
            badge: "RUNNING",
            paused: false,
            lastActivity: 1,
            spentUsd: 1,
            budgetUsd: 40,
            needsRecovery: false,
            pendingApprovals: 0,
            complexityScore: 4,
            problemStatement: "",
            repoPath: "/x",
            sourceType: "greenfield",
            timelineId: "t1",
            degradedModes: [],
            integratedSha: null,
            sprint: null,
          },
          agents: [],
          tasks: [],
          approvals: [],
          checkpoints: cks,
          lastSeq: 4,
        };
      return {};
    },
    post: async () => ({}),
    follow: () => Promise.resolve(),
  } as unknown as DaemonClient;
  const app = createApp(meetingsApi, () => {});
  await app.openProject("p1");
  const t = await testRender(() => <Meetings app={app} />, { width: 170, height: 34 });
  await Bun.sleep(40);
  await t.renderOnce();
  const frame = t.captureCharFrame();
  t.renderer.destroy();
  expect(frame).toContain("◆ kickoff");
  expect(frame).toContain("◇ standup-1-1");
  expect(frame).toContain("Standup — sprint 1");
  expect(frame).toContain("restart here");
});

test("git & integration: behind glyphs, rebase hints and the screen frame", async () => {
  const { behindGlyphs, rebaseHint } = await import("../src/screens/GitIntegration.tsx");
  expect(behindGlyphs(0)).toBe("");
  expect(behindGlyphs(3)).toBe("▸▸▸");
  expect(behindGlyphs(9)).toBe("▸▸▸▸▸▸+3");
  expect(rebaseHint({ behind: 0, ahead: 2 })).toBe("up to date");
  expect(rebaseHint({ behind: 2, ahead: 0 })).toBe("fast-forwardable");
  expect(rebaseHint({ behind: 2, ahead: 1 })).toBe("rebase 2 behind");

  const gitApi = {
    endpoint: { url: "http://127.0.0.1:1", token: "t" },
    get: async (path: string) => {
      if (path.endsWith("/git"))
        return {
          integratedSha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
          worktrees: [
            { agent: "dev-1", branch: "af/T-002-orders", path: "/x/wt/dev-1", ahead: 3, behind: 2 },
            { agent: "dev-2", branch: "af/T-003-ui", path: "/x/wt/dev-2", ahead: 1, behind: 0 },
          ],
          behindCount: 1,
          queue: {
            current: { taskId: "T-002", branch: "af/T-002-orders", attempts: 1 },
            queue: [{ taskId: "T-004", agentId: "dev-2", position: 1 }],
          },
          conflicts: [{ taskId: "T-005", files: ["api/orders.ts"] }],
          shadowRefs: 4,
        };
      if (path.endsWith("/state"))
        return {
          project: {
            id: "p1",
            name: "demo",
            phase: "sprint_active",
            badge: "RUNNING",
            paused: false,
            lastActivity: 1,
            spentUsd: 1,
            budgetUsd: 40,
            needsRecovery: false,
            pendingApprovals: 0,
            complexityScore: 4,
            problemStatement: "",
            repoPath: "/x",
            sourceType: "greenfield",
            timelineId: "t1",
            degradedModes: [],
            integratedSha: null,
            sprint: null,
          },
          agents: [],
          tasks: [],
          approvals: [],
          checkpoints: [],
          lastSeq: 2,
        };
      return {};
    },
    post: async () => ({}),
    follow: () => Promise.resolve(),
  } as unknown as DaemonClient;
  const app = createApp(gitApi, () => {});
  await app.openProject("p1");
  const t = await testRender(() => <GitIntegration app={app} />, { width: 170, height: 36 });
  await Bun.sleep(40);
  await t.renderOnce();
  const frame = t.captureCharFrame();
  t.renderer.destroy();
  expect(frame).toContain("a1b2c3d4e5");
  expect(frame).toContain("behind: 1");
  expect(frame).toContain("shadow refs:");
  expect(frame).toContain("T-002 (in 1 attempt)");
  expect(frame).toContain("1. T-004 (dev-2)");
  expect(frame).toContain("▸▸");
  expect(frame).toContain("rebase 2 behind");
  expect(frame).toContain("T-005: api/orders.ts");
});

test("qa screen: folds runs, failures and flaky marks; frame lists them", async () => {
  const { foldQa } = await import("../src/screens/QAScreen.tsx");
  const evs = [
    { type: "qa.run_started", seq: 1, taskId: "T-2", payload: { runId: "qa-1", target: "af/qa/candidate-0001-T-2" } },
    { type: "qa.test_result", seq: 2, taskId: "T-2", payload: { runId: "qa-1", testId: "a > ok", status: "passed" } },
    {
      type: "qa.test_result",
      seq: 3,
      taskId: "T-2",
      payload: { runId: "qa-1", testId: "a > boom", status: "failed", message: "expected 1" },
    },
    {
      type: "qa.test_result",
      seq: 4,
      taskId: "T-2",
      payload: {
        runId: "qa-1",
        testId: "a > timing",
        status: "passed",
        message: "flaky: failed then passed on re-run",
      },
    },
    {
      type: "qa.run_completed",
      seq: 5,
      taskId: "T-2",
      payload: { runId: "qa-1", target: "af/qa/candidate-0001-T-2", passed: 2, failed: 1, durationMs: 812 },
    },
  ] as unknown as AnyEvent[];
  const fold = foldQa(evs);
  expect(fold.runs[0]).toMatchObject({ runId: "qa-1", passed: 2, failed: 1, durationMs: 812 });
  expect(fold.failures["qa-1"]![0]).toContain("a > boom");
  expect(fold.flaky).toEqual(["a > timing"]);

  const qaApi = {
    endpoint: { url: "http://127.0.0.1:1", token: "t" },
    get: async (path: string) => {
      if (path.endsWith("/state"))
        return {
          project: {
            id: "p1",
            name: "demo",
            phase: "sprint_active",
            badge: "RUNNING",
            paused: false,
            lastActivity: 1,
            spentUsd: 1,
            budgetUsd: 40,
            needsRecovery: false,
            pendingApprovals: 0,
            complexityScore: 4,
            problemStatement: "",
            repoPath: "/x",
            sourceType: "greenfield",
            timelineId: "t1",
            degradedModes: [],
            integratedSha: null,
            sprint: null,
          },
          agents: [],
          tasks: [],
          approvals: [],
          checkpoints: [],
          lastSeq: 0,
        };
      return {};
    },
    post: async () => ({}),
    follow: (_id: string, _after: number, onEvent: (e: unknown) => void) => {
      for (const e of evs) onEvent({ ...e, projectId: "p1", timelineId: "t1" });
      return Promise.resolve();
    },
  } as unknown as DaemonClient;
  const app = createApp(qaApi, () => {});
  await app.openProject("p1");
  const t = await testRender(() => <QAScreen app={app} />, { width: 160, height: 30 });
  await Bun.sleep(40);
  await t.renderOnce();
  const frame = t.captureCharFrame();
  t.renderer.destroy();
  expect(frame).toContain("candidate-0001-T-2");
  expect(frame).toContain("a > boom");
  expect(frame).toContain("flaky (1)");
  expect(frame).toContain("a > timing");
});

test("every DESIGN §11 breakpoint (P12-09)", async () => {
  const { agentDot } = await import("../src/layout/Header.tsx");
  // width
  expect(layoutFor(160, 40)).toMatchObject({ tooSmall: false, navCompact: false, inspector: 44 });
  expect(layoutFor(150, 40)).toMatchObject({ inspector: 36, navCompact: false });
  expect(layoutFor(125, 40)).toMatchObject({ inspector: 0, navCompact: false });
  expect(layoutFor(110, 40)).toMatchObject({ inspector: 0, navCompact: true, tooSmall: false });
  expect(layoutFor(99, 40)).toMatchObject({ tooSmall: true });
  // height
  expect(layoutFor(170, 40).eventRows).toBe(5);
  expect(layoutFor(170, 35).eventRows).toBe(2);
  expect(layoutFor(170, 31).eventRows).toBe(0);
  // header dots carry a glyph, not only a colour (§12)
  expect(["working", "error", "paused", "waiting_input", "idle"].map(agentDot)).toEqual(["●", "✗", "‖", "?", "○"]);
});
