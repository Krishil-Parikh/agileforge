// Effective budgets per project (TA §7.3; plan P12-02): `/budget set` overrides (project input `budgets`) win, then
// the wizard's budgetUsd (project cap), then the daemon's llm config defaults. Spend helpers read the store, so the
// cost API, the LLM budget gate and the advisor all agree on one number.
import type { ProjectRuntime } from "./hub.ts";
import { readProjectInput, writeProjectInput } from "./team.ts";

export interface Budgets {
  project_usd: number;
  per_sprint_usd: number;
  advisor_calls_per_sprint: number;
}

export function effectiveBudgets(rt: ProjectRuntime, defaults: Budgets): Budgets {
  const wiz = readProjectInput<{ budgetUsd?: number }>(rt, "wizard", {});
  const over = readProjectInput<Partial<Budgets>>(rt, "budgets", {});
  return {
    project_usd: over.project_usd ?? wiz.budgetUsd ?? defaults.project_usd,
    per_sprint_usd: over.per_sprint_usd ?? defaults.per_sprint_usd,
    advisor_calls_per_sprint: over.advisor_calls_per_sprint ?? defaults.advisor_calls_per_sprint,
  };
}

export function setBudgets(rt: ProjectRuntime, patch: Partial<Budgets>): Partial<Budgets> {
  const cur = readProjectInput<Partial<Budgets>>(rt, "budgets", {});
  const next = { ...cur };
  for (const k of ["project_usd", "per_sprint_usd", "advisor_calls_per_sprint"] as const) {
    const v = patch[k];
    if (v === undefined) continue;
    if (!Number.isFinite(v) || v < 0) throw new Error(`${k} must be a non-negative number`);
    next[k] = v;
  }
  writeProjectInput(rt, "budgets", next);
  return next;
}

/** Start of the open sprint (0 = none). */
export function sprintStartedAt(rt: ProjectRuntime): number {
  return (
    rt.store.get<{ s: number | null }>(
      "SELECT started_at AS s FROM sprints WHERE project_id=$p AND status != 'completed' ORDER BY number DESC LIMIT 1",
      { p: rt.id },
    )?.s ?? 0
  );
}

export function spend(rt: ProjectRuntime): { projectUsd: number; sprintUsd: number } {
  const projectUsd =
    rt.store.get<{ s: number | null }>("SELECT SUM(cost_usd) AS s FROM agents WHERE project_id=$p", { p: rt.id })?.s ??
    0;
  const since = sprintStartedAt(rt);
  const sprintUsd = since
    ? (rt.store.get<{ s: number | null }>(
        "SELECT SUM(json_extract(payload_json,'$.costUsd')) AS s FROM events WHERE project_id=$p AND type='llm.usage' AND ts >= $t",
        { p: rt.id, t: since },
      )?.s ?? 0)
    : 0;
  return { projectUsd, sprintUsd };
}
