export { aheadBehind, defaultBranch, GitError, git, gitRaw, isRepo, log, revParse, tryRevParse } from "./git.ts";
export { changedFiles, createCandidate, deleteBranch, fastForward, type ProbeResult, probeMerge } from "./merge.ts";
export { MergeQueue, type MergeQueueItem, type MergeQueueView } from "./merge-queue.ts";
export { INTEGRATED, normaliseRepo, type RepoInfo, type RepoSource, writeSkeleton } from "./repo.ts";
export * from "./types.ts";
export {
  addWorktree,
  isDirty,
  listWorktrees,
  removeWorktree,
  repairWorktrees,
  type WorktreeInfo,
  worktreeDir,
} from "./worktrees.ts";
export const PACKAGE_NAME = "@agileforge/gitops";
export { commitPathsOnto } from "./commit-onto.ts";
export {
  abortIntegration,
  type ConflictBlock,
  type ConflictFile,
  continueIntegration,
  formatConflictReport,
  type IntegrationState,
  isRebasing,
  scanConflictLines,
  scanFiles,
  startIntegration,
} from "./conflicts.ts";
export { isAncestor, type RebaseResult, rebaseOnto } from "./rebase.ts";
