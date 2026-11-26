// Integration primitives (TA §17.2): conflict probe without touching any working tree, candidate branches,
// guarded fast-forward of `integrated`.
import { git, gitRaw, tryRevParse } from "./git.ts";

export interface ProbeResult {
  clean: boolean;
  tree: string | null;
  conflicts: string[];
  /** True when head already contains base (plain fast-forward possible). */
  fastForward: boolean;
}

/** `git merge-tree --write-tree` detects conflicts without a checkout. */
export function probeMerge(repo: string, base: string, head: string): ProbeResult {
  const baseSha = git(repo, ["rev-parse", base]);
  const headSha = git(repo, ["rev-parse", head]);
  const ff = gitRaw(repo, ["merge-base", "--is-ancestor", baseSha, headSha]).code === 0;
  const r = gitRaw(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", baseSha, headSha]);
  const lines = r.out.trim().split(/\r?\n/);
  if (r.code === 0) return { clean: true, tree: lines[0] ?? null, conflicts: [], fastForward: ff };
  if (r.code === 1)
    return { clean: false, tree: lines[0] ?? null, conflicts: lines.slice(1).filter(Boolean), fastForward: false };
  throw new Error(`merge-tree failed: ${r.err}`);
}

/**
 * Candidate = integrated + task, as a commit on `candidateBranch`, built from the merge-tree result (no checkout).
 * A fast-forwardable head is used as-is to keep history linear.
 */
export function createCandidate(
  repo: string,
  base: string,
  head: string,
  candidateBranch: string,
  message: string,
): string {
  const p = probeMerge(repo, base, head);
  if (!p.clean || !p.tree) throw new Error(`cannot build candidate: conflicts in ${p.conflicts.join(", ")}`);
  const sha = p.fastForward
    ? git(repo, ["rev-parse", head])
    : git(repo, [
        "commit-tree",
        p.tree,
        "-p",
        git(repo, ["rev-parse", base]),
        "-p",
        git(repo, ["rev-parse", head]),
        "-m",
        message,
      ]);
  git(repo, ["update-ref", `refs/heads/${candidateBranch}`, sha]);
  return sha;
}

/** Moves `branch` to `to` only if it still points at `expectedOld` (compare-and-swap). */
export function fastForward(repo: string, branch: string, to: string, expectedOld: string): void {
  const ok = gitRaw(repo, ["merge-base", "--is-ancestor", expectedOld, to]).code === 0;
  if (!ok) throw new Error(`${to} does not contain ${branch}@${expectedOld.slice(0, 7)}; refusing a non-fast-forward`);
  git(repo, ["update-ref", `refs/heads/${branch}`, to, expectedOld]);
}

export function deleteBranch(repo: string, branch: string): void {
  if (tryRevParse(repo, branch)) gitRaw(repo, ["update-ref", "-d", `refs/heads/${branch}`]);
}

export function changedFiles(repo: string, from: string, to: string): string[] {
  return git(repo, ["diff", "--name-only", from, to]).split(/\r?\n/).filter(Boolean);
}
