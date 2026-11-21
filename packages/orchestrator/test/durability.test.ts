import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWorktree, INTEGRATED, revParse, worktreeDir } from "@agileforge/gitops";
import {
  ensureDeveloper,
  ensureRepo,
  forkFromCheckpoint,
  ProjectHub,
  pauseProject,
  projectState,
  recover,
  recoveryInfo,
  resumeProject,
  sessionLeaf,
  takeCheckpoint,
  transition,
} from "../src/index.ts";

const noWorkers = { pauseAgents: async () => {}, resumeAgents: async () => {}, stopAgents: async () => {} };

function project() {
  const home = mkdtempSync(join(tmpdir(), "af-dur-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "d",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureRepo(rt);
  return { hub, rt };
}

test("lifecycle: legal transitions only; entering phases names its checkpoint", () => {
  const { rt } = project();
  expect(transition(rt, "preflight")).toEqual({ kind: "project_start", label: "Project start" });
  expect(() => transition(rt, "sprint_active")).toThrow(/illegal/);
  expect(rt.log.after(rt.id, 0).some((e) => e.type === "project.phase_changed")).toBe(true);
});

test("pause takes a checkpoint; resume clears recovery; fork rewinds to a new timeline keeping the old", async () => {
  const { hub, rt } = project();
  ensureDeveloper(rt, "dev-01");
  const wt = worktreeDir(rt.project.repo_path, "dev-01");
  addWorktree(rt.project.repo_path, wt, "af/T-1", revParse(rt.project.repo_path, INTEGRATED));
  const sess = rt.repos.agents.require("dev-01").session_file;
  mkdirSync(join(sess, ".."), { recursive: true });
  writeFileSync(
    sess,
    `${JSON.stringify({ type: "session", id: "s" })}\n${JSON.stringify({ type: "message", id: "ent_1", parentId: null })}\n`,
  );
  const ck = await takeCheckpoint(rt, "standup_complete", "Sprint 1 · Standup 1");
  writeFileSync(join(wt, "after.txt"), "later\n");
  writeFileSync(
    sess,
    `${readFileSync(sess, "utf8")}${JSON.stringify({ type: "message", id: "ent_2", parentId: "ent_1" })}\n`,
  );
  await pauseProject(rt, noWorkers);
  expect(rt.project.paused).toBe(1);
  const oldTl = rt.project.timeline_id;
  const fresh = await forkFromCheckpoint(hub, rt, ck.id);
  expect(fresh.project.timeline_id).not.toBe(oldTl);
  expect(sessionLeaf(sess)).toBe("ent_1");
  const s = projectState(fresh);
  expect(s.checkpoints.map((c) => c.label)).toEqual(expect.arrayContaining(["Sprint 1 · Standup 1", "Paused"]));
  await resumeProject(fresh, noWorkers);
  expect(fresh.project.paused).toBe(0);
}, 120_000);

test("crash recovery: IN_FLIGHT → OUTCOME_UNKNOWN, interrupted tasks blocked, summary until resumed", async () => {
  const { rt } = project();
  ensureDeveloper(rt, "dev-01");
  const now = Date.now();
  rt.tx(() => {
    rt.repos.tasks.insert({
      id: "T-9",
      project_id: rt.id,
      sprint_id: null,
      title: "x",
      spec_yaml: "",
      lane: null,
      stage: "working",
      assigned_agent_id: "dev-01",
      branch: "af/T-9",
      merge_sha: null,
      attempts: 1,
      created_at: now,
      updated_at: now,
    });
    rt.repos.toolExecutions.insert({
      call_id: "c1",
      project_id: rt.id,
      agent_id: "dev-01",
      task_id: "T-9",
      tool: "shell",
      args_json: "{}",
      state: "IN_FLIGHT",
      result_summary: null,
      diff: null,
      started_at: now,
      finished_at: null,
    });
  });
  const r = recover(rt)!;
  expect(r.summary).toContain("1 tool call with unknown outcome");
  expect(rt.repos.toolExecutions.require("c1").state).toBe("OUTCOME_UNKNOWN");
  expect(rt.repos.tasks.require("T-9").stage).toBe("blocked");
  expect(recoveryInfo(rt)).toMatchObject({ needed: true });
  await resumeProject(rt, noWorkers);
  expect(recoveryInfo(rt).needed).toBe(false);
});
