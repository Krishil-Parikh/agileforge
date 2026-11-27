// Costs & telemetry API (plan P12-02; TA §25.4, DESIGN §6.20): roll-ups by any grouping, spend series, fallbacks,
// budgets vs spend, a task's trace tree, CSV export, and `/budget set` (per-project overrides). Everything is folded
// from the event log by @agileforge/telemetry. Owner: apps/daemon.
import { effectiveBudgets, type ProjectHub, setBudgets, spend } from "@agileforge/orchestrator";
import {
  fallbacks,
  GROUPS,
  type GroupBy,
  renderTrace,
  rollup,
  spendSeries,
  taskTrace,
  toCsv,
  totals,
  traceTree,
  usageSamples,
} from "@agileforge/telemetry";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

export interface CostsDeps {
  hub: ProjectHub;
  defaults: () => { project_usd: number; per_sprint_usd: number; advisor_calls_per_sprint: number };
}

const parseBy = (v: string | null): GroupBy =>
  (GROUPS as readonly string[]).includes(v ?? "") ? (v as GroupBy) : "agent";

export function costsRoutes(r: HttpRouter, deps: CostsDeps): void {
  const load = (id: string) => {
    const rt = deps.hub.get(id);
    const events = rt.log.after(rt.id, 0, 1_000_000);
    const sprintOf = (taskId: string) => rt.repos.tasks.get(taskId)?.sprint_id ?? null;
    return { rt, events, samples: usageSamples(events), sprintOf };
  };

  r.get("/projects/:id/costs", (req, p) => {
    const q = new URL(req.url).searchParams;
    const by = parseBy(q.get("by"));
    const { rt, events, samples, sprintOf } = load(p.id!);
    const b = effectiveBudgets(rt, deps.defaults());
    const s = spend(rt);
    const task = q.get("task");
    const trace = task ? taskTrace(traceTree(events), task) : null;
    return json({
      by,
      rows: rollup(samples, by, sprintOf),
      total: totals(samples),
      series: spendSeries(samples, Number(q.get("buckets") ?? 24) || 24),
      fallbacks: fallbacks(events),
      budgets: { ...b, spentProjectUsd: s.projectUsd, spentSprintUsd: s.sprintUsd },
      ...(trace ? { trace, traceText: renderTrace(trace) } : {}),
    });
  });

  r.get("/projects/:id/costs.csv", (req, p) => {
    const by = parseBy(new URL(req.url).searchParams.get("by"));
    const { samples, sprintOf } = load(p.id!);
    return new Response(toCsv(rollup(samples, by, sprintOf), by), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="costs-by-${by}.csv"`,
      },
    });
  });

  r.post("/projects/:id/budget", async (req, p) => {
    const rt = deps.hub.get(p.id!);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const num = (k: string) => (body[k] === undefined ? undefined : Number(body[k]));
    const patch = {
      ...(num("project_usd") !== undefined ? { project_usd: num("project_usd")! } : {}),
      ...(num("per_sprint_usd") !== undefined ? { per_sprint_usd: num("per_sprint_usd")! } : {}),
      ...(num("advisor_calls_per_sprint") !== undefined
        ? { advisor_calls_per_sprint: num("advisor_calls_per_sprint")! }
        : {}),
    };
    try {
      setBudgets(rt, patch);
    } catch (e) {
      return json({ error: String(e instanceof Error ? e.message : e) }, 400);
    }
    rt.tx(() =>
      rt.emit({
        type: "cost.budget_warning",
        payload: {
          scope: "budget_set",
          spentUsd: spend(rt).projectUsd,
          budgetUsd: effectiveBudgets(rt, deps.defaults()).project_usd,
        },
      }),
    );
    return json(effectiveBudgets(rt, deps.defaults()));
  });
}
