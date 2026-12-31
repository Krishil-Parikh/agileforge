// P12-08: merged / committed / reverted entries from git, a commit's file diff, a file at a ref, blame per line.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWorktree, git, INTEGRATED, revParse, worktreeDir } from "@agileforge/gitops";
import { ensureRepo, ProjectHub } from "@agileforge/orchestrator";
import { blame, diffEntries, diffsRoutes } from "../src/diffs-api.ts";
import { HttpRouter } from "../src/http.ts";

const commit = (cwd: string, file: string, text: string, msg: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, ["add", "-A"]);
  git(cwd, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", msg]);
  return git(cwd, ["rev-parse", "HEAD"]);
};

test("diff entries by state, blame with agent + task, routes validate input", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-diffs-")));
  const rt = hub.create({
    name: "d",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  const repo = ensureRepo(rt);
  commit(repo, "a.ts", "one\ntwo\n", "feat(T-001): a\n\nAgent: dev-be-01\nTask: T-001");
  const second = commit(repo, "a.ts", "one\nTWO\nthree\n", "fix(T-002): a\n\nAgent: dev-fe-01\nTask: T-002");
  commit(repo, "b.ts", "x\n", 'Revert "something"\n\nThis reverts commit abc.');
  git(repo, ["branch", "-f", INTEGRATED, "HEAD"]);
  const wt = worktreeDir(repo, "dev-qa");
  addWorktree(repo, wt, "af/T-003-x", revParse(repo, INTEGRATED));
  commit(wt, "c.ts", "c\n", "feat(T-003): c\n\nAgent: dev-qa\nTask: T-003");

  const merged = diffEntries(repo, "merged");
  expect(merged.find((e) => e.sha === second)).toMatchObject({
    path: "a.ts",
    added: 2,
    removed: 1,
    agentId: "dev-fe-01",
    taskId: "T-002",
  });
  expect(diffEntries(repo, "committed").map((e) => [e.path, e.taskId])).toEqual([["c.ts", "T-003"]]);
  expect(diffEntries(repo, "reverted").map((e) => e.path)).toEqual(["b.ts"]);
  const b = blame(repo, INTEGRATED, "a.ts");
  expect(b.map((l) => [l.line, l.text, l.agentId, l.taskId])).toEqual([
    [1, "one", "dev-be-01", "T-001"],
    [2, "TWO", "dev-fe-01", "T-002"],
    [3, "three", "dev-fe-01", "T-002"],
  ]);

  const r = new HttpRouter();
  diffsRoutes(r, { hub });
  const get = async (q: string) => (await r.handle(new Request(`http://x/projects/${rt.id}${q}`)))!;
  expect(
    ((await (await get(`/diff?sha=${second}&path=a.ts`)).json()) as { data: { diff: string } }).data.diff,
  ).toContain("+TWO");
  expect(((await (await get("/file?path=a.ts")).json()) as { data: { text: string } }).data.text).toBe(
    "one\nTWO\nthree\n",
  );
  expect((await get("/file?path=../etc/passwd")).status).toBe(400);
  expect((await get("/diffs?state=bogus")).status).toBe(400);
  const files = (await (await get("/files")).json()) as { data: { sha: string; files: string[] } };
  expect(files.data.files).toEqual(expect.arrayContaining(["a.ts", "b.ts"]));
  expect(files.data.sha).toBe(revParse(repo, INTEGRATED));
  const all = (await (await get("/diffs?state=merged&all=1")).json()) as { data: { entries: { sha: string }[] } };
  expect(all.data.entries.map((e) => e.sha)).toContain(second);
}, 60_000);
