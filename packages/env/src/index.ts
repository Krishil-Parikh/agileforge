export {
  constraintsFor,
  DEGRADED_MODES,
  type DegradedMode,
  lspMode,
  modeById,
  type ReplanResult,
  replan,
} from "./degraded.ts";
export { type InstallAttempt, type InstallResult, install } from "./install.ts";
export { CORE_NEEDS, dedupe, needsFromTags, needsFromTask, TAG_NEEDS } from "./needs.ts";
export { RECIPES, type Recipe, recipesFor } from "./recipes.ts";
export {
  checkTool,
  compareVersions,
  defaultRunner,
  machineInfo,
  type Runner,
  type ScanResult,
  scan,
  summarize,
} from "./scan.ts";
export { PACKAGE_MANAGERS, TOOLS, toolById } from "./tools.ts";
export * from "./types.ts";
export const PACKAGE_NAME = "@agileforge/env";
