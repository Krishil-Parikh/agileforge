// Minimal allow/ask/deny evaluation for profile permission maps (wildcards, most specific match wins; deny beats
// all). P5 replaces this with @agileforge/policy (OpenCode rule format + ordered evaluation).
import type { HookDecision, ToolCallInfo } from "@agileforge/harness";

export type PermissionMap = Record<string, Record<string, "allow" | "ask" | "deny">>;

export function globToRegExp(glob: string): RegExp {
  const esc = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${esc}$`, "s");
}

export function evaluate(
  rules: Record<string, "allow" | "ask" | "deny"> | undefined,
  subject: string,
): "allow" | "ask" | "deny" {
  if (!rules) return "allow";
  const hits = Object.entries(rules).filter(([pat]) => globToRegExp(pat).test(subject));
  if (hits.some(([, v]) => v === "deny")) return "deny";
  if (!hits.length) return "allow";
  hits.sort((a, b) => b[0].replace(/\*/g, "").length - a[0].replace(/\*/g, "").length);
  return hits[0]![1];
}

export function permissionHook(perms: PermissionMap, opts: { autoApprove?: boolean } = {}) {
  return (c: ToolCallInfo): HookDecision => {
    const args = (c.args ?? {}) as Record<string, unknown>;
    const subject = c.tool === "shell" ? String(args.command ?? "") : String(args.path ?? args.patch ?? "*");
    const group =
      c.tool === "shell" ? perms.shell : c.tool === "edit" || c.tool === "write" ? perms.edit : perms[c.tool];
    const d = evaluate(group, subject);
    if (d === "deny") return { action: "deny", reason: `${c.tool} "${subject.slice(0, 80)}" is denied by policy` };
    if (d === "ask" && !opts.autoApprove) return { action: "ask", reason: `${c.tool}: ${subject.slice(0, 200)}` };
    return { action: "allow" };
  };
}
