// Pre-merge rebase (TA §16.3 "before requesting a merge, each one rebases onto the latest integrated if it moved";
// plan P10-10). Runs in the agent's worktree under the non-interactive git env (no editor can block it).
// A conflicting rebase is aborted so the worktree is exactly as before; the conflicted files are reported and the
// integration-mode flow (P10-13, gitops/conflicts.ts) or the agent resolves them.
import { gitRaw, revParse } from "./git.ts";
import { isDirty } from "./worktrees.ts";

export type RebaseResult =
  | { status: "up_to_date"; head: string }
  | { status: "rebased"; head: string; from: string; onto: string }
  | { status: "conflict"; files: string[]; onto: string }
  | { status: "dirty"; files: string[] };

/** True when `ancestor` is reachable from `of`. */
export function isAncestor(cwd: string, ancestor: string, of: string): boolean {
  return gitRaw(cwd, ["merge-base", "--is-ancestor", ancestor, of]).code === 0;
}

export function rebaseOnto(worktree: string, onto: string): RebaseResult {
  const ontoSha = revParse(worktree, onto);
  const head = revParse(worktree, "HEAD");
  if (isAncestor(worktree, ontoSha, head)) return { status: "up_to_date", head };
  const dirty = isDirty(worktree);
  if (dirty.length) return { status: "dirty", files: dirty };
  const r = gitRaw(worktree, ["rebase", "--no-autostash", ontoSha]);
  if (r.code === 0) return { status: "rebased", head: revParse(worktree, "HEAD"), from: head, onto: ontoSha };
  const files = gitRaw(worktree, ["diff", "--name-only", "--diff-filter=U"])
    .out.split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  gitRaw(worktree, ["rebase", "--abort"]);
  return { status: "conflict", files, onto: ontoSha };
}
