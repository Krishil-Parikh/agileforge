// scanConflictLines cases adapted from can1357/oh-my-pi@2843591798:packages/coding-agent/test/tools/conflict-detect.test.ts
// (import path changed; `!` for our noUncheckedIndexedAccess). Integration-mode tests below are AgileForge's own.
import { describe, expect, it, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addWorktree,
  continueIntegration,
  formatConflictReport,
  git,
  INTEGRATED,
  isRebasing,
  normaliseRepo,
  revParse,
  scanConflictLines,
  startIntegration,
  worktreeDir,
} from "../src/index.ts";

describe("scanConflictLines", () => {
  it("detects a 2-way conflict with correct line numbers and labels", () => {
    const lines = [
      "line A",
      "<<<<<<< HEAD",
      "ours one",
      "ours two",
      "=======",
      "theirs one",
      ">>>>>>> feature/x",
      "line Z",
    ];
    const blocks = scanConflictLines(lines, 1);
    expect(blocks).toHaveLength(1);
    const block = blocks[0]!;
    expect(block.startLine).toBe(2);
    expect(block.separatorLine).toBe(5);
    expect(block.endLine).toBe(7);
    expect(block.baseLine).toBeUndefined();
    expect(block.oursLabel).toBe("HEAD");
    expect(block.theirsLabel).toBe("feature/x");
    expect(block.oursLines).toEqual(["ours one", "ours two"]);
    expect(block.theirsLines).toEqual(["theirs one"]);
  });

  it("detects a 3-way diff3 conflict with base section", () => {
    const blocks = scanConflictLines(
      ["<<<<<<< HEAD", "ours", "||||||| merged common ancestor", "base", "=======", "theirs", ">>>>>>> branch"],
      1,
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.baseLine).toBe(3);
    expect(blocks[0]!.baseLabel).toBe("merged common ancestor");
    expect(blocks[0]!.baseLines).toEqual(["base"]);
    expect(blocks[0]!.oursLines).toEqual(["ours"]);
    expect(blocks[0]!.theirsLines).toEqual(["theirs"]);
  });

  it("offsets line numbers by firstLineNumber", () => {
    const blocks = scanConflictLines(["<<<<<<<", "o", "=======", "t", ">>>>>>>"], 100);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.startLine).toBe(100);
    expect(blocks[0]!.separatorLine).toBe(102);
    expect(blocks[0]!.endLine).toBe(104);
  });

  it("returns multiple blocks in file order", () => {
    const blocks = scanConflictLines(
      ["<<<<<<< A", "o1", "=======", "t1", ">>>>>>> A", "middle", "<<<<<<< B", "o2", "=======", "t2", ">>>>>>> B"],
      1,
    );
    expect(blocks.map((b) => b.oursLabel)).toEqual(["A", "B"]);
  });

  it("ignores unclosed openers", () => {
    const blocks = scanConflictLines(["<<<<<<< HEAD", "ours", "=======", "theirs"], 1);
    expect(blocks).toEqual([]);
  });

  it("ignores mis-shaped or indented marker lookalikes", () => {
    const blocks = scanConflictLines(
      [" <<<<<<< HEAD", " =======", " >>>>>>> branch", "<<<<<<<x", "========", ">>>>>>>x", "const a = 1;"],
      1,
    );
    expect(blocks).toEqual([]);
  });

  it("accepts label-less markers", () => {
    const blocks = scanConflictLines(["<<<<<<<", "ours", "=======", "theirs", ">>>>>>>"], 1);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.oursLabel).toBeUndefined();
    expect(blocks[0]!.theirsLabel).toBeUndefined();
  });

  it("treats a re-opened `<<<<<<<` as a fresh block", () => {
    const blocks = scanConflictLines(
      ["<<<<<<< first", "stale ours", "<<<<<<< second", "good ours", "=======", "good theirs", ">>>>>>> end"],
      1,
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.oursLabel).toBe("second");
    expect(blocks[0]!.oursLines).toEqual(["good ours"]);
  });

  it("detects conflicts in CRLF files and stores LF-normalized sections", () => {
    const blocks = scanConflictLines(["<<<<<<< HEAD\r", "ours\r", "=======\r", "theirs\r", ">>>>>>> feat\r"], 1);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.oursLabel).toBe("HEAD");
    expect(blocks[0]!.theirsLabel).toBe("feat");
    expect(blocks[0]!.oursLines).toEqual(["ours"]);
    expect(blocks[0]!.theirsLines).toEqual(["theirs"]);
  });
});

// ---- integration mode (P10-13) ----
const commit = (cwd: string, file: string, text: string, msg: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, ["add", "-A"]);
  git(cwd, ["commit", "-q", "-m", msg]);
  return git(cwd, ["rev-parse", "HEAD"]);
};

function conflicted() {
  const dir = join(mkdtempSync(join(tmpdir(), "af-integ-")), "repo");
  normaliseRepo({ type: "greenfield" }, dir);
  commit(dir, "routes.ts", "a\nb\nc\n", "base");
  git(dir, ["branch", "-f", INTEGRATED, "HEAD"]);
  const base = revParse(dir, INTEGRATED);
  const wt = worktreeDir(dir, "dev-1");
  const other = worktreeDir(dir, "dev-2");
  addWorktree(dir, wt, "af/T-1", base);
  addWorktree(dir, other, "af/T-2", base);
  commit(wt, "routes.ts", "a\nMINE\nc\n", "T-1");
  git(dir, ["branch", "-f", INTEGRATED, commit(other, "routes.ts", "a\nTHEIRS\nc\n", "T-2")]);
  return { dir, wt, base };
}

test("startIntegration leaves the conflict in place with a report of both sides", () => {
  const { wt } = conflicted();
  const s = startIntegration(wt, INTEGRATED);
  expect(s.status).toBe("conflicts");
  if (s.status !== "conflicts") return;
  expect(s.files.map((f) => f.path)).toEqual(["routes.ts"]);
  expect(s.files[0]!.blocks[0]).toMatchObject({ oursLines: ["THEIRS"], theirsLines: ["MINE"] });
  expect(isRebasing(wt)).toBe(true);
  const report = formatConflictReport(s.files);
  expect(report).toContain("routes.ts:2-6");
  expect(report).toContain("ours (integrated");
  expect(report).toContain("    MINE");
}, 60_000);

test("continueIntegration refuses while markers remain, then finishes the rebase on top of integrated", () => {
  const { dir, wt } = conflicted();
  startIntegration(wt, INTEGRATED);
  expect(continueIntegration(wt).status).toBe("unresolved");
  // addWorktree on a stopped rebase must not throw the rebase away (next attempt reuses the worktree)
  addWorktree(dir, wt, "af/T-1", revParse(dir, "af/T-1"));
  expect(isRebasing(wt)).toBe(true);
  writeFileSync(join(wt, "routes.ts"), "a\nTHEIRS\nMINE\nc\n");
  const r = continueIntegration(wt);
  expect(r.status).toBe("rebased");
  expect(isRebasing(wt)).toBe(false);
  expect(git(wt, ["rev-parse", "HEAD~1"])).toBe(revParse(dir, INTEGRATED));
  expect(readFileSync(join(wt, "routes.ts"), "utf8")).toBe("a\nTHEIRS\nMINE\nc\n");
  expect(git(wt, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("af/T-1"); // branch moved, not detached
}, 60_000);

test("a resolution identical to integrated is skipped, not an error", () => {
  const { dir, wt } = conflicted();
  startIntegration(wt, INTEGRATED);
  writeFileSync(join(wt, "routes.ts"), "a\nTHEIRS\nc\n");
  expect(continueIntegration(wt).status).toBe("rebased");
  expect(revParse(wt, "HEAD")).toBe(revParse(dir, INTEGRATED));
}, 60_000);
