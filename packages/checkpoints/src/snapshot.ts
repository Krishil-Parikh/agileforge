// Code + memory snapshots as shadow commits (TA §24.1). A temporary index captures a worktree's full state
// (tracked + untracked, honouring .gitignore) without touching the real index, HEAD or any branch.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, gitRaw, tryRevParse } from "@agileforge/gitops";

// One namespace per checkpoint: `<id>/integrated`, `<id>/memory`, `<id>/wt/<agent>` (a ref can't also be a
// directory, so the TA's `refs/agileforge/checkpoints/<id>` is the namespace and `/integrated` its main ref).
export const CKPT_REF = (id: string) => `refs/agileforge/checkpoints/${id}/integrated`;
export const CKPT_WT_REF = (id: string, agentId: string) => `refs/agileforge/checkpoints/${id}/wt/${agentId}`;
export const CKPT_MEM_REF = (id: string) => `refs/agileforge/checkpoints/${id}/memory`;

/** Commits the current state of `dir` (a worktree or the repo) to a shadow commit; optionally only `pathspec`. */
export function snapshotDir(
  dir: string,
  message: string,
  opts: { pathspec?: string; parent?: string | null } = {},
): {
  commit: string;
  tree: string;
} {
  const tmp = mkdtempSync(join(tmpdir(), "af-idx-"));
  const env = { GIT_INDEX_FILE: join(tmp, "index") };
  try {
    const head = opts.parent === undefined ? tryRevParse(dir, "HEAD") : opts.parent;
    if (head) git(dir, ["read-tree", head], env);
    git(dir, ["add", "-A", ...(opts.pathspec ? ["--", opts.pathspec] : [])], env);
    let tree = git(dir, ["write-tree"], env);
    if (opts.pathspec) {
      // Keep only the subtree (e.g. `.team-memory`) so restoring it never touches code.
      const sub = gitRaw(dir, ["rev-parse", `${tree}:${opts.pathspec}`]);
      tree = sub.code === 0 ? sub.out.trim() : git(dir, ["hash-object", "-t", "tree", "--stdin"], undefined, "");
    }
    const commit = git(dir, ["commit-tree", tree, ...(head && !opts.pathspec ? ["-p", head] : []), "-m", message]);
    return { commit, tree };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Restores a worktree to a snapshot: HEAD/branch back to the snapshot's parent commit, working files to the
 * snapshot tree (so uncommitted work at checkpoint time comes back as uncommitted changes).
 */
export function restoreDir(dir: string, snapshotCommit: string): void {
  const parent = gitRaw(dir, ["rev-parse", `${snapshotCommit}^`]);
  const base = parent.code === 0 ? parent.out.trim() : snapshotCommit;
  git(dir, ["reset", "-q", "--hard", base]);
  git(dir, ["clean", "-q", "-fd"]);
  // A commit is a valid tree-ish; avoid `^{tree}` (MSYS git on Windows brace-expands it).
  git(dir, ["read-tree", "-u", "--reset", snapshotCommit]);
  git(dir, ["reset", "-q", "--mixed", base]);
}

/** Restores `.team-memory/` in the repo working tree from a memory snapshot (subtree commit). */
export function restoreMemory(repo: string, memoryCommit: string, prefix = ".team-memory"): void {
  const tmp = mkdtempSync(join(tmpdir(), "af-mem-"));
  const env = { GIT_INDEX_FILE: join(tmp, "index") };
  try {
    rmSync(join(repo, prefix), { recursive: true, force: true });
    git(repo, ["read-tree", `--prefix=${prefix}/`, memoryCommit], env);
    git(repo, ["checkout-index", "-a", "-f"], env);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
