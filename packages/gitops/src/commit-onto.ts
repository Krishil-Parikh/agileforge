// Commit working-tree paths onto a branch without touching HEAD, the index or the checkout (daemon-written records:
// the .team-memory vault after ingestion, meeting notes, merge records — TA §13.1 "daemon-written records").
// A temporary index starts from the branch tip, the given paths are re-added from the working tree, and the ref is
// moved with compare-and-swap so a concurrent integrator fast-forward can never be lost.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, gitRaw, tryRevParse } from "./git.ts";

export function commitPathsOnto(
  repo: string,
  branch: string,
  paths: string[],
  message: string,
): { sha: string; changed: boolean } {
  const tip = tryRevParse(repo, branch);
  if (!tip) throw new Error(`branch ${branch} does not exist`);
  const tmp = mkdtempSync(join(tmpdir(), "af-idx-"));
  const env = { GIT_INDEX_FILE: join(tmp, "index") };
  try {
    git(repo, ["read-tree", tip], env);
    // -A within the given paths: additions, modifications and deletions; --force so .gitignore can't hide the vault.
    git(repo, ["add", "-A", "--force", "--", ...paths], env);
    const tree = git(repo, ["write-tree"], env).trim();
    const tipTree = git(repo, ["log", "-1", "--format=%T", tip]).trim(); // not ^{tree}: MSYS brace-expands it
    if (tree === tipTree) return { sha: tip, changed: false };
    const sha = git(repo, ["commit-tree", tree, "-p", tip, "-m", message]).trim();
    const r = gitRaw(repo, ["update-ref", `refs/heads/${branch}`, sha, tip]);
    if (r.code !== 0) throw new Error(`${branch} moved while committing (${r.err.trim()}); retry`);
    return { sha, changed: true };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
