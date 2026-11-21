import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addWorktree,
  createCandidate,
  fastForward,
  git,
  INTEGRATED,
  listWorktrees,
  normaliseRepo,
  probeMerge,
  removeWorktree,
  repairWorktrees,
  revParse,
  worktreeDir,
} from "../src/index.ts";

const commit = (cwd: string, file: string, text: string, msg: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, ["add", "-A"]);
  git(cwd, ["commit", "-q", "-m", msg]);
  return git(cwd, ["rev-parse", "HEAD"]);
};

test("greenfield normalise creates repo, integrated branch and skeleton", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "af-git-")), "repo");
  const info = normaliseRepo({ type: "greenfield" }, dir);
  expect(info.created).toBe(true);
  expect(revParse(dir, INTEGRATED)).toBe(info.integratedSha);
  expect(existsSync(join(dir, ".team-memory", "index.md"))).toBe(true);
  expect(normaliseRepo({ type: "greenfield" }, dir).created).toBe(false);
}, 60_000);

test("worktrees from integrated, clean merge → candidate → fast-forward; conflict detected without checkout", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "af-git-")), "repo");
  normaliseRepo({ type: "greenfield" }, dir);
  commit(dir, "shared.txt", "a\nb\nc\n", "base");
  git(dir, ["branch", "-f", INTEGRATED, "HEAD"]);
  const base = revParse(dir, INTEGRATED);
  const w1 = worktreeDir(dir, "dev-1");
  const w2 = worktreeDir(dir, "dev-2");
  addWorktree(dir, w1, "af/T-1", base);
  addWorktree(dir, w2, "af/T-2", base);
  expect(listWorktrees(dir).length).toBe(3);
  commit(w1, "shared.txt", "a\nB1\nc\n", "T-1");
  commit(w2, "shared.txt", "a\nB2\nc\n", "T-2");

  const p1 = probeMerge(dir, INTEGRATED, "af/T-1");
  expect(p1).toMatchObject({ clean: true, fastForward: true });
  const cand = createCandidate(dir, INTEGRATED, "af/T-1", "af/qa/candidate-0001", "merge T-1");
  fastForward(dir, INTEGRATED, cand, base);
  expect(revParse(dir, INTEGRATED)).toBe(cand);

  const p2 = probeMerge(dir, INTEGRATED, "af/T-2");
  expect(p2.clean).toBe(false);
  expect(p2.conflicts).toContain("shared.txt");
  expect(() => fastForward(dir, INTEGRATED, revParse(dir, "af/T-2"), cand)).toThrow(/non-fast-forward/);
}, 60_000);

test("repairWorktrees recreates a deleted worktree from its branch", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "af-git-")), "repo");
  normaliseRepo({ type: "greenfield" }, dir);
  const w = worktreeDir(dir, "dev-1");
  addWorktree(dir, w, "af/T-9", revParse(dir, INTEGRATED));
  removeWorktree(dir, w);
  expect(existsSync(w)).toBe(false);
  expect(repairWorktrees(dir, [{ path: w, branch: "af/T-9" }])).toEqual([w]);
  expect(existsSync(w)).toBe(true);
}, 60_000);
