// Screen 20 Costs & telemetry (DESIGN §6.20; plan P12-03): usage per agent/profile/provider/task/phase with a bar,
// spend sparkline, cache-hit rate, fallbacks; inspector with budgets (bars) and the trace tree of the selected task.
// Keys: g group, t trace (task grouping), b pick a budget then + / − to change it, x export CSV, r refresh.
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { bar, sparkline } from "../components/Sparkline.ts";
import { registerScreenKeys } from "../screen-keys.ts";
import { formatTokens, formatUsd } from "../util/format.ts";

export const COST_GROUPS = ["agent", "profile", "provider", "task", "phase"] as const;
type Group = (typeof COST_GROUPS)[number];
export const BUDGET_KEYS = ["project_usd", "per_sprint_usd", "advisor_calls_per_sprint"] as const;

export interface CostRow {
  key: string;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
  cacheHitRate: number;
}

export interface CostsView {
  by: Group;
  rows: CostRow[];
  total: CostRow;
  series: number[];
  fallbacks: { from: string; to: string; count: number }[];
  budgets: {
    project_usd: number;
    per_sprint_usd: number;
    advisor_calls_per_sprint: number;
    spentProjectUsd: number;
    spentSprintUsd: number;
  };
  traceText?: string[];
}

export function costsCsv(v: CostsView): string {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [
    `${v.by},calls,input_tokens,cached_input_tokens,output_tokens,cost_usd`,
    ...v.rows.map((r) =>
      [esc(r.key), r.calls, r.inputTokens, r.cachedInputTokens, r.outputTokens, r.costUsd.toFixed(6)].join(","),
    ),
  ].join("\n");
}

export function Costs(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [group, setGroup] = createSignal<Group>("agent");
  const [view, setView] = createSignal<CostsView | null>(null);
  const [sel, setSel] = createSignal(0);
  const [trace, setTrace] = createSignal(false);
  const [budgetKey, setBudgetKey] = createSignal(0);
  const load = () => {
    const id = app.projectId();
    if (!id) return;
    const row = view()?.rows[sel()];
    const task = trace() && group() === "task" && row ? `&task=${encodeURIComponent(row.key)}` : "";
    void app.api
      .get<CostsView>(`/projects/${id}/costs?by=${group()}${task}`)
      .then(setView)
      .catch(() => setView(null));
  };
  load();
  const rows = () => view()?.rows ?? [];
  const max = () => Math.max(0, ...rows().map((r) => r.costUsd));
  const changeBudget = (dir: 1 | -1) => {
    const k = BUDGET_KEYS[budgetKey()]!;
    const cur = view()?.budgets[k] ?? 0;
    const step = k === "advisor_calls_per_sprint" ? 1 : 5;
    void app.api
      .post(`/projects/${app.projectId()}/budget`, { [k]: Math.max(0, cur + dir * step) })
      .then(() => load())
      .catch((e) => app.notify(String(e), "warn"));
  };

  registerScreenKeys("costs", (k) => {
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(Math.max(0, rows().length - 1), s + 1));
    else if (k === "g") {
      setGroup((g) => COST_GROUPS[(COST_GROUPS.indexOf(g) + 1) % COST_GROUPS.length]!);
      setSel(0);
      load();
    } else if (k === "t") {
      if (group() !== "task") {
        setGroup("task");
        setSel(0);
      }
      setTrace((x) => !x);
      load();
    } else if (k === "b") setBudgetKey((i) => (i + 1) % BUDGET_KEYS.length);
    else if (k === "+" || k === "=") changeBudget(1);
    else if (k === "-") changeBudget(-1);
    else if (k === "x") {
      const v = view();
      if (!v) return true;
      const file = join(homedir(), `agileforge-costs-${app.projectId()}-by-${v.by}.csv`);
      writeFileSync(file, `${costsCsv(v)}\n`, "utf8");
      app.notify(`Exported ${v.rows.length} rows → ${file}`, "info");
    } else if (k === "r") load();
    else return false;
    return true;
  });

  const used = (k: (typeof BUDGET_KEYS)[number]) => {
    const b = view()?.budgets;
    return k === "project_usd" ? (b?.spentProjectUsd ?? 0) : k === "per_sprint_usd" ? (b?.spentSprintUsd ?? 0) : 0;
  };

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title={`Usage by ${group()}`} flexGrow={1}>
        <box flexDirection="row" gap={2}>
          <text fg={t().fg}>{`total ${formatUsd(view()?.total.costUsd ?? 0)}`}</text>
          <text fg={t().info}>{sparkline(view()?.series ?? [], { width: 32 })}</text>
          <text fg={t().muted}>
            {`cache ${Math.round(((view()?.total.cachedInputTokens ?? 0) / Math.max(1, view()?.total.inputTokens ?? 0)) * 100)}%`}
          </text>
        </box>
        <Table<CostRow>
          theme={t()}
          selected={sel()}
          rows={rows()}
          maxRows={14}
          empty="No spend yet."
          columns={[
            { title: group(), width: 18, get: (r) => r.key },
            { title: "in", width: 8, get: (r) => formatTokens(r.inputTokens) },
            { title: "cached", width: 8, get: (r) => formatTokens(r.cachedInputTokens) },
            { title: "out", width: 8, get: (r) => formatTokens(r.outputTokens) },
            { title: "$", width: 9, get: (r) => formatUsd(r.costUsd) },
            { title: "", width: 14, get: (r) => bar(r.costUsd, max(), 10) },
          ]}
        />
        <Show when={(view()?.fallbacks ?? []).length}>
          <text
            fg={t().warn}
          >{`fallbacks: ${(view()?.fallbacks ?? []).map((f) => `${f.from}→${f.to} ×${f.count}`).join(", ")}`}</text>
        </Show>
      </Panel>
      <Panel theme={t()} title="Budgets & trace" width={52}>
        <For each={[...BUDGET_KEYS]}>
          {(k, i) => (
            <box flexDirection="row" gap={1}>
              <Show when={budgetKey() === i()}>
                <Badge theme={t()} text="±" tone="accent" />
              </Show>
              <text fg={t().fg}>
                {k === "advisor_calls_per_sprint"
                  ? `advisor calls/sprint ${view()?.budgets.advisor_calls_per_sprint ?? "—"}`
                  : `${k === "project_usd" ? "project" : "sprint"} ${formatUsd(used(k))} / ${formatUsd(view()?.budgets[k] ?? 0)} ${bar(used(k), view()?.budgets[k] ?? 0, 10)}`}
              </text>
            </box>
          )}
        </For>
        <Show
          when={trace() && (view()?.traceText ?? []).length}
          fallback={<text fg={t().muted}>t: trace tree for the selected task</text>}
        >
          <For each={(view()?.traceText ?? []).slice(0, 18)}>
            {(l) => <text fg={l.includes("✗") ? t().danger : t().fg}>{l}</text>}
          </For>
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["g", "group"],
            ["t", "trace"],
            ["b +/-", "budget"],
            ["x", "csv"],
          ]}
        />
      </Panel>
    </box>
  );
}
