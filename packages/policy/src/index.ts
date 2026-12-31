// Secret redaction lives in @agileforge/shared (events need it and may not import policy); re-exported here as the
// policy surface for callers that think of redaction as policy (TA §22.3).
export { REDACTED, redact, redactValue } from "@agileforge/shared";
export {
  APPROVAL_KINDS,
  type ApprovalConfig,
  ApprovalConfigSchema,
  type ApprovalKind,
  type ApprovalPayload,
  ApprovalPayloadSchema,
  autoApproved,
  BLOCKING_KINDS,
  interruptOn,
  kindForTool,
} from "./approvals.ts";
export {
  type Decision,
  evaluate,
  evaluateShell,
  MUTATING_ACTIONS,
  READ_ONLY_MODES,
  shellSegments,
} from "./evaluate.ts";
export {
  type Effect,
  mergeRulesets,
  type PermissionConfig,
  type Rule,
  type Ruleset,
  toRuleset,
  wildcardMatch,
} from "./rules.ts";
export * from "./types.ts";
export const PACKAGE_NAME = "@agileforge/policy";
export { type ShellRisk, type ShellScope, shellRisk } from "./shell-risk.ts";
