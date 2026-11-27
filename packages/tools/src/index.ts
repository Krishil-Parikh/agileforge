export { contractAcceptTool, contractCheckTool, contractProposeTool, contractTools } from "./contracts.ts";
export { unifiedDiff } from "./diff.ts";
export { applyHashline, fileTag, hashlineTool, numbered, parseHashline } from "./edit/hashline.ts";
export { applyEdits, editTool, normalizeForFuzzyMatch } from "./edit/replace.ts";
export { globTool, grepTool, guardWrite, listTool, readTool, writeTool } from "./fs.ts";
export { commitMessage, git, gitCommitTool, gitDiffTool, gitStatusTool } from "./git.ts";
export { rel, resolveIn } from "./paths.ts";
export { builtinTools, type EditStrategy, ToolRegistry } from "./registry.ts";
export { detectRunner, parseJUnit, runTests, runTestsTool } from "./run-tests.ts";
export {
  AUTO_BACKGROUND_MS,
  killJobsOf,
  runningJobs,
  shellKillTool,
  shellStatusTool,
  shellTool,
  until,
} from "./shell.ts";
export { capTail, MAX_BYTES, MAX_LINES, spill } from "./truncate.ts";
export * from "./types.ts";
export const PACKAGE_NAME = "@agileforge/tools";
export { askAdvisorTool, consultTools, requestHumanTool } from "./consult.ts";
export { integrationContinueTool } from "./integration.ts";
export { setLspLauncher } from "./lsp/client.ts";
export { newDiagnosticsGate } from "./lsp/gate.ts";
export { defaultServers, diagnosticIdentity, LspManager, lspFor, setLspManager } from "./lsp/manager.ts";
export {
  lspDefinitionTool,
  lspDiagnosticsTool,
  lspMoveFileTool,
  lspReferencesTool,
  lspRenameTool,
  lspTools,
} from "./lsp/tools.ts";
export { McpConnection, type McpServerSpec } from "./mcp.ts";
export { editPlugin, lspPlugin, ptyPlugin, registerToolPlugins, shellPlugin } from "./plugins.ts";
