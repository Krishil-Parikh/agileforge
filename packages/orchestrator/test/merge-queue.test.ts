// Merge queue + parallel-agent heads-up through the real integrator (P9-05, TA Â§17.2â€“17.3).
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, INTEGRATED, revParse } from "@agileforge/gitops";
import {
  ensureDeveloper,
  ensureRepo,
  mergeQueue,
  ProjectHub,
  queueMerge,
  registerMergeEffects,
  requestMerge,
} from "../src/index.ts";

function project() {
  const home = mkdtempSync(join(tmpdir(), "af-mq-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "mq",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureRepo(rt);
  const repo = rt.project.repo_path;
  git(repo, ["checkout", "-B", INTEGRATED]);
  return { rt, repo };
}

const commitOn = (repo: string, branch: string, file: string, base: string) => {
  git(repo, ["checkout", "-b", branch, base]);
  writeFileSync(join(repo, file), `// ${file}\n`);
  git(repo, ["add", "."]);
  git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", `add ${file}`]);
  git(repo, ["checkout", base]);
};

test("requestMerge tracks the queue and emits an agent heads-up when integrated moves", async () => {
  const { rt, repo } = project();
  const head0 = revParse(repo, INTEGRATED);
  commitOn(repo, "af/T-1", "a.txt", INTEGRATED);
  // A parallel agent on T-2 is still working when T-1 merges.
  ensureDeveloper(rt, "dev-02");
  rt.tx(() => {
    rt.repos.tasks.insert({
      id: "T-2",
      project_id: rt.id,
      sprint_id: null,
      title: "parallel",
      spec_yaml: "id: T-2\ntitle: parallel\n",
      lane: "backend",
      stage: "working",
      assigned_agent_id: "dev-02",
      branch: null,
      merge_sha: null,
      attempts: 1,
      created_at: Date.now(),
      updated_at: Date.now(),
    });
  });

  const q = mergeQueue(rt.id);
  expect(q.size).toBe(0);
  registerMergeEffects(rt);
  rt.outbox.start();
  const result = await requestMerge(rt, { taskId: "T-1", branch: "af/T-1", agentId: "dev-01", testCommand: "exit 0" });
  await rt.outbox.idle();
  expect(result.status).toBe("merged");
  if (result.status !== "merged") return;
  // The outbox graph_refresh may add a chore commit on top; the merged sha must be an ancestor of integrated.
  const anc = Bun.spawnSync([
    "git",
    "-C",
    repo,
    "merge-base",
    "--is-ancestor",
    result.integratedSha,
    INTEGRATED,
  ]).exitCode;
  expect(anc).toBe(0);
  expect(q.size).toBe(0); // claimed and released
  expect(q.view().current).toBeNull();

  const messages = rt.log.after(rt.id, 0).filter((e) => e.type === "agent.message");
  expect(messages.length).toBe(1);
  const p = messages[0]!.payload as { to: string; kind: string; body: string };
  expect([p.to, p.kind]).toEqual(["dev-02", "integrated_moved"]);
  expect(p.body).toContain("Rebase");
  void head0;
}, 60_000);

test("qa failure reopens the queue item for a debugging pass", async () => {
  const { rt, repo } = project();
  commitOn(repo, "af/T-3", "c.txt", INTEGRATED);
  commitOn(repo, "af/T-4", "d.txt", INTEGRATED);
  const q = mergeQueue(rt.id);
  // Pre-seed the queue order so T-4 is next when T-3 fails.
  q.enqueue({ taskId: "T-3", branch: "af/T-3", agentId: "dev-01", queuedAt: 0 });
  q.enqueue({ taskId: "T-4", branch: "af/T-4", agentId: "dev-02", queuedAt: 0 });
  const r = await requestMerge(rt, { taskId: "T-3", branch: "af/T-3", agentId: "dev-01", testCommand: "exit 1" });
  expect(r.status).toBe("qa_failed");
  const v = q.view();
  expect(v.current).toBeNull();
  // T-3 went to the back of the line behind T-4 (requestMerge also enqueued, dedup keeps one).
  expect(v.queue.map((x) => x.taskId)).toEqual(["T-4", "T-3"]);
  expect(q.position("T-3")).toBe(2);
}, 60_000);

test("queueMerge drives git_merge through the outbox → merged, task_merged checkpoint, graph_refresh queued", async () => {
  const { rt, repo } = project();
  ensureDeveloper(rt, "dev-09");
  rt.tx(() =>
    rt.repos.tasks.insert({
      id: "T-9",
      project_id: rt.id,
      sprint_id: null,
      title: "queued merge",
      spec_yaml: "id: T-9\ntitle: queued merge\n",
      lane: "backend",
      stage: "working",
      assigned_agent_id: "dev-09",
      branch: "af/T-9",
      merge_sha: null,
      attempts: 1,
      created_at: Date.now(),
      updated_at: Date.now(),
    }),
  );
  commitOn(repo, "af/T-9", "z.txt", INTEGRATED);
  registerMergeEffects(rt);
  rt.outbox.start();
  queueMerge(rt, { taskId: "T-9", branch: "af/T-9", agentId: "dev-09", testCommand: "exit 0" });
  await rt.outbox.idle();
  const t = rt.repos.tasks.require("T-9");
  expect(t.stage).toBe("done");
  expect(t.merge_sha).toBeTruthy();
  expect(rt.repos.checkpointsFor(rt.id).map((c) => c.kind)).toContain("task_merged");
  expect(rt.outbox.rows().some((r) => r.kind === "graph_refresh" && r.status === "done")).toBe(true);
  expect(rt.repos.tasks.require("T-9").stage).toBe("done");
}, 60_000);

test("acceptance check failure on the candidate blocks the merge (P9-07 wiring)", async () => {
  const { rt, repo } = project();
  commitOn(repo, "af/T-7", "seven.txt", INTEGRATED);
  const before = revParse(repo, INTEGRATED);
  const r = await requestMerge(rt, {
    taskId: "T-7",
    branch: "af/T-7",
    agentId: "dev-07",
    testCommand: "exit 0",
    acceptance: [{ reqId: "REQ-042", testId: "covers_42" }],
  });
  expect(r.status).toBe("qa_failed");
  expect(revParse(repo, INTEGRATED)).toBe(before); // integrated stayed green
  const done = rt.log
    .after(rt.id, 0)
    .filter((e) => e.type === "qa.test_result")
    .map((e) => e.payload.testId);
  expect(done).toContain("acceptance:REQ-042 → covers_42");
}, 120_000);

test("a flaky-only candidate merges and opens a qa fix task (P9-09 wiring)", async () => {
  const { rt, repo } = project();
  // Commit a deterministic flake onto the branch: fails on the first process, passes on the re-run.
  git(repo, ["checkout", "-b", "af/T-8", INTEGRATED]);
  const { writeFileSync: wfs } = require("node:fs");
  wfs(
    join(repo, "f.test.ts"),
    'import { expect, test } from "bun:test";\nimport { existsSync, writeFileSync } from "node:fs";\nconst s = existsSync(".flaky"); if (!s) writeFileSync(".flaky", "1");\ntest("flaky marker", () => expect(s).toBe(true));\n',
  );
  git(repo, ["add", "."]);
  git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "flaky test"]);
  git(repo, ["checkout", INTEGRATED]);
  const r = await requestMerge(rt, { taskId: "T-8", branch: "af/T-8", agentId: "dev-08" });
  expect(r.status).toBe("merged");
  const fix = rt.repos.tasks.where({ project_id: rt.id }).find((x) => x.title.includes("flaky"));
  expect(fix).toBeTruthy();
  expect(fix?.lane).toBe("qa");
}, 180_000);
