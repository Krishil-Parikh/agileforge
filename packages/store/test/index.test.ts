import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openControlStore, Repos, Store } from "../src/index.ts";

const project = (id = "p1") => ({
  id,
  name: "demo",
  problem_statement: "build a todo app",
  source_type: "greenfield" as const,
  source_uri: null,
  repo_path: "/tmp/repo",
  workspace_mode: "isolated" as const,
  phase: "initializing" as const,
  paused: 0,
  complexity_score: null,
  degraded_modes_json: "[]",
  active_checkpoint_id: null,
  timeline_id: "tl_1",
  created_at: 1,
  updated_at: 1,
});

test("migrations create every §23 table and are idempotent", () => {
  const s = new Store(":memory:");
  expect(migrate(s)).toEqual(["0001_core.sql", "0002_project_inputs.sql"]);
  expect(migrate(s)).toEqual([]);
  const tables = s.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name);
  for (const t of ["projects", "agents", "tasks", "leases", "checkpoints", "events", "outbox", "approvals"]) {
    expect(tables).toContain(t);
  }
});

test("pragmas are applied on a file database", () => {
  const dir = mkdtempSync(join(tmpdir(), "af-store-"));
  const s = openControlStore(join(dir, "control.sqlite"));
  expect(s.get<{ journal_mode: string }>("PRAGMA journal_mode")?.journal_mode).toBe("wal");
  expect(s.get<{ foreign_keys: number }>("PRAGMA foreign_keys")?.foreign_keys).toBe(1);
  expect(s.get<{ synchronous: number }>("PRAGMA synchronous")?.synchronous).toBe(2);
  s.close();
});

test("repos round-trip and FK cascade", () => {
  const s = openControlStore(":memory:");
  const r = new Repos(s);
  r.projects.insert(project());
  expect(r.projects.update("p1", { phase: "preflight" }).phase).toBe("preflight");
  r.tasks.insert({
    id: "T-1",
    project_id: "p1",
    sprint_id: null,
    title: "a",
    spec_yaml: "",
    lane: null,
    stage: "working_queued",
    assigned_agent_id: null,
    branch: null,
    merge_sha: null,
    attempts: 0,
    created_at: 1,
    updated_at: 1,
  });
  r.projects.delete("p1");
  expect(r.tasks.get("T-1")).toBeUndefined();
});

test("afterCommit runs only on commit, never on rollback", () => {
  const s = openControlStore(":memory:");
  const fired: string[] = [];
  s.tx(() => s.afterCommit(() => fired.push("a")));
  expect(() =>
    s.tx(() => {
      s.afterCommit(() => fired.push("b"));
      throw new Error("boom");
    }),
  ).toThrow("boom");
  s.tx(() => s.tx(() => s.afterCommit(() => fired.push("nested"))));
  expect(fired).toEqual(["a", "nested"]);
});
