// One worktree per agent (TA §17.1). Adapted from anomalyco/opencode@7f513b15b7:packages/core/src/worktree/git.ts
// (create/remove/list strategy over `git worktree`) — Effect services replaced with direct git CLI calls; added
// creation from an exact base SHA, porcelain parsing, and repair of missing/stale worktrees (TA §24.4).
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { git, gitRaw, tryRevParse } from "./git.ts";

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  head: string;
  main: boolean;
  prunable: boolean;
}

export const worktreeDir = (repo: string, agentId: string) => join(repo, ".agileforge", "worktrees", agentId);

export function listWorktrees(repo: string): WorktreeInfo[] {
  const out = git(repo, ["worktree", "list", "--porcelain"]);
  const items: WorktreeInfo[] = [];
  let cur: Partial<WorktreeInfo> | null = null;
  // Windows git can end porcelain lines with \r\n: a kept "\r" made every branch compare unequal, so a reused
  // worktree ran `checkout -B` onto the branch it already had ("already used by worktree").
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      if (cur?.path) items.push(cur as WorktreeInfo);
      cur = { path: resolve(line.slice(9)), branch: null, head: "", main: items.length === 0, prunable: false };
    } else if (cur && line.startsWith("HEAD ")) cur.head = line.slice(5);
    else if (cur && line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (cur && line.startsWith("prunable")) cur.prunable = true;
  }
  if (cur?.path) items.push(cur as WorktreeInfo);
  return items;
}

/** Creates (or resets) `branch` at `baseSha` and checks it out in a fresh worktree at `path`. */
export function addWorktree(repo: string, path: string, branch: string, baseSha: string): WorktreeInfo {
  const existing = listWorktrees(repo).find((w) => samePath(w.path, path));
  if (existing && existsSync(path)) {
    // A stopped rebase (integration mode) has a detached HEAD: checking the branch out would throw it away.
    if (existing.branch !== branch && !rebaseInProgress(path)) {
      git(path, ["checkout", "-q", "-B", branch, baseSha]);
    }
    return { ...existing, branch, head: git(path, ["rev-parse", "HEAD"]) };
  }
  gitRaw(repo, ["worktree", "prune"]);
  mkdirSync(dirname(path), { recursive: true });
  git(repo, ["worktree", "add", "-q", "-B", branch, path, baseSha]);
  return { path: resolve(path), branch, head: baseSha, main: false, prunable: false };
}

/** True while a rebase is stopped in the worktree at `path`. */
export function rebaseInProgress(path: string): boolean {
  return ["rebase-merge", "rebase-apply"].some((d) => {
    const p = gitRaw(path, ["rev-parse", "--git-path", d]).out.trim();
    return !!p && existsSync(resolve(path, p));
  });
}

export function removeWorktree(repo: string, path: string, force = true): void {
  gitRaw(repo, ["worktree", "remove", ...(force ? ["--force"] : []), path]);
  gitRaw(repo, ["worktree", "prune"]);
}

/** Crash recovery: prune dead entries, recreate expected worktrees from their branch heads. */
export function repairWorktrees(repo: string, expected: Array<{ path: string; branch: string }>): string[] {
  gitRaw(repo, ["worktree", "prune"]);
  const live = listWorktrees(repo);
  const repaired: string[] = [];
  for (const e of expected) {
    if (live.some((w) => samePath(w.path, e.path)) && existsSync(e.path)) continue;
    const sha = tryRevParse(repo, e.branch);
    if (!sha) continue;
    mkdirSync(dirname(e.path), { recursive: true });
    git(repo, ["worktree", "add", "-q", e.path, e.branch]);
    repaired.push(e.path);
  }
  return repaired;
}

export function isDirty(path: string): string[] {
  // Raw output: `git()` trims, which ate the first line's leading status space and so the path's first letter.
  const r = gitRaw(path, ["status", "--porcelain"]);
  if (r.code !== 0) git(path, ["status", "--porcelain"]); // rethrow as GitError
  return r.out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => l.slice(3));
}

/**
 * Same filesystem entry? Compared as real paths, so a Windows 8.3 short name from tmpdir (RUNNER~1) and the long
 * form git prints (runneradmin) are equal — otherwise an existing worktree is missed and `worktree add` fails with
 * "already used by worktree". Case-insensitive on Windows.
 */
function samePath(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return resolve(p);
    }
  };
  const n = (p: string) => (process.platform === "win32" ? real(p).toLowerCase() : real(p));
  return n(a) === n(b);
}
