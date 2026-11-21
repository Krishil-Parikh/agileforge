// Permission rules in OpenCode's config format (vendor/opencode/packages/core/src/v1/config/permission.ts):
//   permissions:
//     shell: { "*": ask, "bun test*": allow, "git push*": deny }
//     edit:  allow            # a bare action applies to every resource
// Wildcard matching adapted from vendor/opencode/packages/core/src/util/wildcard.ts (backslashes normalised, a
// trailing " *" also matches the bare command, case-insensitive on Windows).
// NOTE (OpenCode docs): this is a "should I ask the human?" layer, NOT a security boundary — the sandbox is.
export type Effect = "allow" | "ask" | "deny";

export interface Rule {
  action: string;
  resource: string;
  effect: Effect;
}

export type Ruleset = Rule[];

export type PermissionConfig = Record<string, Effect | Record<string, Effect>>;

export function wildcardMatch(input: string, pattern: string, ignoreCase = false): boolean {
  const normalized = input.replaceAll("\\", "/");
  let escaped = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  if (escaped.endsWith(" .*")) escaped = `${escaped.slice(0, -3)}( .*)?`;
  return new RegExp(`^${escaped}$`, process.platform === "win32" || ignoreCase ? "si" : "s").test(normalized);
}

/** Config map → ordered ruleset (key order is preserved, as OpenCode requires). */
export function toRuleset(cfg: PermissionConfig | undefined): Ruleset {
  if (!cfg) return [];
  const out: Ruleset = [];
  for (const [action, v] of Object.entries(cfg)) {
    if (typeof v === "string") out.push({ action, resource: "*", effect: v });
    else for (const [resource, effect] of Object.entries(v)) out.push({ action, resource, effect });
  }
  return out;
}

/** Per-agent overrides are appended after the base rules (later rulesets refine earlier ones). */
export const mergeRulesets = (...sets: Ruleset[]): Ruleset => sets.flat();
