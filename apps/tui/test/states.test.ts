// P12-12: §7.5 empty / loading / offline / crashed states.
import { expect, test } from "bun:test";
import type { AnyEvent } from "@agileforge/events";
import { SCREENS } from "../src/screens/index.tsx";
import { describe as describeEvent } from "../src/store/selectors.ts";
import { EMPTY_COPY, emptyCopy, shellState, skeletonRows } from "../src/util/screen-state.ts";

test("shell state: offline wins, then loading while the snapshot is missing, else ready", () => {
  expect(shellState({ projectId: "p", hasSnapshot: true, online: false })).toBe("offline");
  expect(shellState({ projectId: "p", hasSnapshot: false, online: true })).toBe("loading");
  expect(shellState({ projectId: null, hasSnapshot: false, online: true })).toBe("ready");
  expect(shellState({ projectId: "p", hasSnapshot: true, online: true })).toBe("ready");
});

test("skeleton rows: muted blocks of varying width within the panel", () => {
  const rows = skeletonRows(6, 40);
  expect(rows).toHaveLength(6);
  expect(new Set(rows.map((r) => r.length)).size).toBeGreaterThan(1);
  expect(rows.every((r) => r.length <= 40 && /^░+$/.test(r))).toBe(true);
});

test("every project screen has empty copy with a why and a fixing key", () => {
  const projectScreens = Object.keys(SCREENS).filter((s) => !["launcher", "wizard", "palette"].includes(s));
  for (const s of projectScreens) {
    expect(EMPTY_COPY[s], s).toBeDefined();
    expect(EMPTY_COPY[s]!.why.length).toBeGreaterThan(5);
    expect(EMPTY_COPY[s]!.hint.length).toBeGreaterThan(0);
  }
  expect(emptyCopy("unknown").hint).toBe("? help");
});

test("agent crash shows as a worded event row", () => {
  const ev = {
    type: "agent.status_changed",
    payload: { from: "working", to: "error", reason: "worker exited 137" },
    ts: 0,
    seq: 1,
    projectId: "p",
    timelineId: "t",
    agentId: "dev-01",
    taskId: null,
  } as unknown as AnyEvent;
  expect(describeEvent(ev)).toBe("✕ crashed (was working): worker exited 137");
});
