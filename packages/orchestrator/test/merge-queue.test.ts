// Merge queue + parallel-agent heads-up through the real integrator (P9-05, TA §17.2–17.3).
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, INTEGRATED, revParse } from "@agileforge/gitops";
import { ensureDeveloper, ensureRepo, mergeQueue, ProjectHub, requestMerge } from "../src/index.ts";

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
  const result = await requestMerge(rt, { taskId: "T-1", branch: "af/T-1", agentId: "dev-01", testCommand: "exit 0" });
  expect(result.status).toBe("merged");
  if (result.status !== "merged") return;
  expect(revParse(repo, INTEGRATED)).toBe(result.integratedSha);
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
