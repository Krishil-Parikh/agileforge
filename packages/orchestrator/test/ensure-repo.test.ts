// In place means the user's own folder, which is often a repository already: with commits, or just `git init`.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, INTEGRATED, revParse } from "@agileforge/gitops";
import { ensureRepo, ProjectHub } from "../src/index.ts";

function inPlace(prepare: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "af-inplace-"));
  prepare(dir);
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-home-")));
  const rt = hub.create({
    name: "x",
    problemStatement: "x",
    sourceType: "local_dir",
    sourceUri: dir,
    workspaceMode: "in_place",
    repoPath: dir,
  });
  return ensureRepo(rt);
}

test("an empty repository gets a first commit and the integrated branch", () => {
  const repo = inPlace((dir) => git(dir, ["init", "-q", "-b", "main"]));
  expect(revParse(repo, INTEGRATED)).toBe(revParse(repo, "main"));
});

test("a repository with history keeps it, and integrated starts from it", () => {
  let head = "";
  const repo = inPlace((dir) => {
    git(dir, ["init", "-q", "-b", "main"]);
    writeFileSync(join(dir, "a.txt"), "a\n");
    git(dir, ["add", "a.txt"]);
    git(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a"]);
    head = revParse(dir, "HEAD");
  });
  expect(revParse(repo, "main")).toBe(head);
  expect(revParse(repo, INTEGRATED)).toBe(head);
});
