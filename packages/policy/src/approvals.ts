// Approval kinds (TA §21.4) and the project's approval config (TA §30.1 `approvals:`), plus the per-tool
// human-in-the-loop map (DeepAgents' `interrupt_on` pattern) mapped onto policy `ask` rules.
import { z } from "zod";
import { type Ruleset, wildcardMatch } from "./rules.ts";

export const APPROVAL_KINDS = [
  "env_install",
  "env_skip_degrade",
  "sme_doc_review",
  "sprint_plan",
  "privileged_shell",
  "network_access",
  "test_oracle_change",
  "budget_limit",
  "debate_deadlock",
  "custom_guidance",
  "merge_to_main",
] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

/** Kinds that block the whole project (toast + bell), vs only the asking agent (design §7.1). */
export const BLOCKING_KINDS = new Set<ApprovalKind>([
  "env_install",
  "env_skip_degrade",
  "sme_doc_review",
  "sprint_plan",
  "debate_deadlock",
  "budget_limit",
  "merge_to_main",
]);

/** Payload every approval card shows (design §6.18): why, the exact change, impact, reversibility. */
export const ApprovalPayloadSchema = z
  .object({
    why: z.string().optional(),
    command: z.string().optional(),
    diff: z.string().optional(),
    options: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
    impact: z.string().optional(),
    reversible: z.boolean().optional(),
    taskId: z.string().optional(),
    evidence: z.array(z.string()).optional(),
  })
  .passthrough();
export type ApprovalPayload = z.infer<typeof ApprovalPayloadSchema>;

export const ApprovalConfigSchema = z.object({
  /** e.g. ["shell:npm test*", "shell:bun test*"] — auto-approved `ask`s. */
  auto_approve: z.array(z.string()).default([]),
  /** Kinds that always go to the human, even when auto-approve would match. */
  always_ask: z
    .array(z.enum(APPROVAL_KINDS))
    .default(["env_install", "network_access", "test_oracle_change", "merge_to_main"]),
});
export type ApprovalConfig = z.infer<typeof ApprovalConfigSchema>;

/** True when an `ask` for `action:resource` of `kind` may be auto-approved by project config. */
export function autoApproved(cfg: ApprovalConfig, kind: ApprovalKind, action: string, resource: string): boolean {
  if (cfg.always_ask.includes(kind)) return false;
  return cfg.auto_approve.some((p) => {
    const i = p.indexOf(":");
    return i > 0 && wildcardMatch(action, p.slice(0, i)) && wildcardMatch(resource, p.slice(i + 1));
  });
}

/** DeepAgents-style `interrupt_on: { tool: true }` becomes an `ask` rule for every resource of that tool. */
export function interruptOn(map: Record<string, boolean>): Ruleset {
  return Object.entries(map)
    .filter(([, v]) => v)
    .map(([action]) => ({ action, resource: "*", effect: "ask" as const }));
}

/** Which approval kind a tool `ask` becomes. */
export function kindForTool(tool: string, args: Record<string, unknown>): ApprovalKind {
  if (tool === "shell")
    return /\b(curl|wget|npm i|npm install|pip install|bun add|apt|brew|winget)\b/.test(String(args.command ?? ""))
      ? "network_access"
      : "privileged_shell";
  if (tool === "edit" || tool === "write")
    return /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\./.test(String(args.path ?? ""))
      ? "test_oracle_change"
      : "privileged_shell";
  return "custom_guidance";
}
