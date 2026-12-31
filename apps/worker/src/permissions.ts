// Tool-call permission hook over @agileforge/policy (OpenCode rule format, ordered evaluation, compound-shell
// splitting). Policy decides whether to ask the human; the sandbox is the security boundary (TA §22).
import type { HookDecision, ToolCallInfo } from "@agileforge/harness";
import {
  type ApprovalConfig,
  autoApproved,
  evaluate as evaluateRule,
  evaluateShell,
  kindForTool,
  type PermissionConfig,
  type Ruleset,
  type ShellScope,
  shellRisk,
  toRuleset,
} from "@agileforge/policy";

export type PermissionMap = PermissionConfig;

/** Back-compat helper used by tests: evaluates one permission group for a subject. */
export function evaluate(
  rules: Record<string, "allow" | "ask" | "deny"> | undefined,
  subject: string,
): "allow" | "ask" | "deny" {
  if (!rules) return "allow";
  return evaluateRule("x", subject, toRuleset({ x: rules })).effect;
}

export function permissionHook(
  perms: PermissionMap,
  opts: {
    autoApprove?: boolean;
    approvals?: ApprovalConfig;
    mode?: () => string;
    /** Rules evaluated with the profile's (e.g. private-memory denials, TA §13.2); a matching deny always wins. */
    extraRules?: Ruleset;
    /** The agent's folders. With it, a shell command that destroys something or leaves them asks (or is refused). */
    scope?: ShellScope;
  } = {},
) {
  const rules = [...(opts.extraRules ?? []), ...toRuleset(perms)];
  return (c: ToolCallInfo): HookDecision => {
    const args = (c.args ?? {}) as Record<string, unknown>;
    const action = c.tool === "write" ? "edit" : c.tool;
    const subject =
      c.tool === "shell" ? String(args.command ?? "") : String(args.path ?? args.patch ?? args.from ?? "*");
    const mode = opts.mode?.();
    const ruled =
      c.tool === "shell"
        ? evaluateShell(subject, rules, mode ? { mode } : {})
        : evaluateRule(action, subject, rules, mode ? { mode } : {});
    if (ruled.effect === "deny") return { action: "deny", reason: ruled.reason };
    const d = (c.tool === "shell" && opts.scope && shellRisk(subject, opts.scope)) || ruled;
    if (d.effect === "deny") return { action: "deny", reason: d.reason };
    if (d.effect === "ask") {
      if (opts.autoApprove) return { action: "allow" };
      if (opts.approvals && autoApproved(opts.approvals, kindForTool(c.tool, args), action, subject))
        return { action: "allow" };
      return { action: "ask", reason: d.reason };
    }
    return { action: "allow" };
  };
}
