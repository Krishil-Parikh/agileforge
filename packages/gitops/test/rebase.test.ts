// Plan P10-10: pre-merge rebase onto a moved `integrated`.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWorktree, git, INTEGRATED, normaliseRepo, rebaseOnto, revParse, worktreeDir } from "../src/index.ts";

const commit = (cwd: string, file: string, text: string, msg: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, ["add", "-A"]);
  git(cwd, ["commit", "-q", "-m", msg]);
  return git(cwd, ["rev-parse", "HEAD"]);
};

function setup() {
  const dir = join(mkdtempSync(join(tmpdir(), "af-rebase-")), "repo");
  normaliseRepo({ type: "greenfield" }, dir);
  commit(dir, "shared.txt", "a\nb\nc\n", "base");
  git(dir, ["branch", "-f", INTEGRATED, "HEAD"]);
  const base = revParse(dir, INTEGRATED);
  const wt = worktreeDir(dir, "dev-1");
  addWorktree(dir, wt, "af/T-1", base);
  // integrated moves on: another task merged.
  const other = worktreeDir(dir, "dev-2");
  addWorktree(dir, other, "af/T-2", base);
  return { dir, wt, other };
}

test("up to date → no-op; moved integrated → rebased on top, own commit kept", () => {
  const { dir, wt, other } = setup();
  commit(wt, "mine.txt", "x\n", "T-1 work");
  expect(rebaseOnto(wt, INTEGRATED).status).toBe("up_to_date");

  const moved = commit(other, "theirs.txt", "y\n", "T-2 work");
  git(dir, ["branch", "-f", INTEGRATED, moved]);
  const r = rebaseOnto(wt, INTEGRATED);
  expect(r.status).toBe("rebased");
  if (r.status !== "rebased") return;
  expect(r.onto).toBe(moved);
  expect(git(wt, ["rev-parse", "HEAD~1"])).toBe(moved);
  expect(readFileSync(join(wt, "theirs.txt"), "utf8")).toBe("y\n");
  expect(readFileSync(join(wt, "mine.txt"), "utf8")).toBe("x\n");
}, 60_000);

test("a conflicting rebase is aborted: files reported, worktree unchanged", () => {
  const { dir, wt, other } = setup();
  const mine = commit(wt, "shared.txt", "a\nMINE\nc\n", "T-1 edit");
  const moved = commit(other, "shared.txt", "a\nTHEIRS\nc\n", "T-2 edit");
  git(dir, ["branch", "-f", INTEGRATED, moved]);
  const r = rebaseOnto(wt, INTEGRATED);
  expect(r).toEqual({ status: "conflict", files: ["shared.txt"], onto: moved });
  expect(revParse(wt, "HEAD")).toBe(mine);
  expect(git(wt, ["status", "--porcelain"])).toBe("");
}, 60_000);

test("uncommitted changes are never rebased over", () => {
  const { dir, wt, other } = setup();
  commit(wt, "mine.txt", "x\n", "T-1 work");
  git(dir, ["branch", "-f", INTEGRATED, commit(other, "theirs.txt", "y\n", "T-2")]);
  writeFileSync(join(wt, "mine.txt"), "edited, not committed\n");
  expect(rebaseOnto(wt, INTEGRATED)).toEqual({ status: "dirty", files: ["mine.txt"] });
}, 60_000);

test("addWorktree is idempotent for the branch a worktree already has (CRLF porcelain on Windows)", () => {
  const { dir, wt } = setup();
  const head = revParse(wt, "HEAD");
  // contract review attached it first; the task run attaches the same worktree + branch again
  expect(() => addWorktree(dir, wt, "af/T-1", revParse(dir, INTEGRATED))).not.toThrow();
  expect(revParse(wt, "HEAD")).toBe(head);
}, 60_000);
