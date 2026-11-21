// Ordered permission evaluation (TA §8.8, Claude Code's pattern, re-implemented): deny rules → ask rules → mode →
// allow rules. A catch-all resource ("*") is the action's default, consulted only when no specific rule matched —
// so `{"*": ask, "bun test*": allow}` allows `bun test` and asks for everything else, while any matching deny wins.
import { type Effect, type Rule, type Ruleset, wildcardMatch } from "./rules.ts";

export interface Decision {
  effect: Effect;
  rule?: Rule;
  reason: string;
}

/** Modes that forbid mutating actions regardless of rules (TA §10.4: meetings and reviews don't write code). */
export const READ_ONLY_MODES = new Set(["meeting", "review", "planning"]);
export const MUTATING_ACTIONS = new Set(["edit", "write", "shell", "git_commit", "external_directory"]);

export function evaluate(action: string, resource: string, rules: Ruleset, opts: { mode?: string } = {}): Decision {
  const forAction = rules.filter((r) => wildcardMatch(action, r.action));
  const specific = forAction.filter((r) => r.resource !== "*" && wildcardMatch(resource, r.resource));
  const deny =
    specific.find((r) => r.effect === "deny") ??
    forAction.find((r) => r.resource === "*" && r.effect === "deny" && r.action !== "*");
  if (deny)
    return { effect: "deny", rule: deny, reason: `${action} "${clip(resource)}" matches deny rule "${deny.resource}"` };
  const ask = specific.find((r) => r.effect === "ask");
  if (ask) return { effect: "ask", rule: ask, reason: `${action}: ${clip(resource)}` };
  if (opts.mode && READ_ONLY_MODES.has(opts.mode) && MUTATING_ACTIONS.has(action)) {
    return { effect: "deny", reason: `${action} is not allowed in ${opts.mode} mode` };
  }
  const allow = specific.find((r) => r.effect === "allow");
  if (allow) return { effect: "allow", rule: allow, reason: `matches allow rule "${allow.resource}"` };
  // Defaults: the last catch-all for this action wins (OpenCode's last-match-wins), then "ask".
  const fallback = forAction.filter((r) => r.resource === "*").at(-1);
  if (fallback)
    return {
      effect: fallback.effect,
      rule: fallback,
      reason: `${action}: ${clip(resource)} (default ${fallback.effect})`,
    };
  return { effect: "allow", reason: "no rule for this action" };
}

const clip = (s: string) => (s.length > 160 ? `${s.slice(0, 157)}…` : s);

/** Splits a compound shell command so `ok && rm -rf x` cannot hide behind an allowed prefix. */
export function shellSegments(command: string): string[] {
  return command
    .split(/\s*(?:&&|\|\||;|\||\n)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Evaluates every segment of a shell command; the strictest decision wins. */
export function evaluateShell(command: string, rules: Ruleset, opts: { mode?: string } = {}): Decision {
  const order: Record<Effect, number> = { allow: 0, ask: 1, deny: 2 };
  let worst: Decision = { effect: "allow", reason: "empty command" };
  for (const seg of shellSegments(command)) {
    const d = evaluate("shell", seg, rules, opts);
    if (order[d.effect] > order[worst.effect] || worst.reason === "empty command") worst = d;
    if (d.effect === "deny") break;
  }
  return worst;
}
