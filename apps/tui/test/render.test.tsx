import { expect, test } from "bun:test";
import type { DaemonClient } from "@agileforge/events";
import { testRender } from "@opentui/solid";
import { createApp } from "../src/app.ts";
import { AppShell, layoutFor } from "../src/layout/AppShell.tsx";
import { Launcher } from "../src/screens/Launcher.tsx";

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
