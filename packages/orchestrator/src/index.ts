export { type Decision as ApprovalDecision, requestApproval, resolveApproval, waitForApproval } from "./approvals.ts";
export { type NewProject, ProjectHub, ProjectRuntime } from "./hub.ts";
export { type MergeOutcome, requestMerge } from "./integrator.ts";
export { agentPaths, ensureProjectDirs, homeDir, type ProjectPaths, projectPaths, projectsDir } from "./paths.ts";
export {
  addDegradedMode,
  clearDegradedMode,
  degradedModes,
  installCard,
  type PreflightOptions,
  type PreflightResult,
  runPreflight,
} from "./preflight.ts";
export {
  type AgentHost,
  ensureDeveloper,
  ensureRepo,
  runSingleTask,
  type SingleTaskResult,
  setStage,
} from "./single-task.ts";
export { branchFor, parseTaskCard, type TaskCard, TaskCardSchema, taskCardYaml } from "./task-card.ts";
export * from "./types.ts";
export { agentView, approvalView, badgeFor, projectState, type RecoveryInfo, summary, taskView } from "./views.ts";
export const PACKAGE_NAME = "@agileforge/orchestrator";
