// Screen 19 Advisor & supervisor (design §8.2; plan P11-12): consultations (who asked, topic, diagnosis, cost) with
// the evidence-backed advice of the selected one, the sprint's advisor budget, and the supervisor's detector alerts
// with the action each one took. `c` = consult now (asks the selected/working agent to call ask_advisor).
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, EmptyState, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { formatUsd } from "../util/format.ts";

export interface Consultation {
  id: string;
  agentId: string;
  taskId: string | null;
  topic: string;
  advice: {
    diagnosis?: string;
    recommendedSteps?: string[];
    rootCauseHypotheses?: { hypothesis: string; confidence: string }[];
  } | null;
  model: string;
  costUsd: number;
  at: number;
}

export interface OversightView {
  calls: Consultation[];
  usage: { calls: number; usd: number };
  budget: { calls: number; usd: number };
  alerts: {
    agentId: string | null;
    taskId: string | null;
    detector: string;
    severity: string;
    message: string;
    action?: string;
    at: number;
  }[];
}

export function budgetLine(v: OversightView | null): string {
  if (!v) return "—";
  return `advisor this sprint: ${v.usage.calls}/${v.budget.calls} calls · ${formatUsd(v.usage.usd)} / ${formatUsd(v.budget.usd)}`;
}

export function Oversight(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [view, setView] = createSignal<OversightView | null>(null);
  const [sel, setSel] = createSignal(0);
  const load = () => {
    const id = app.projectId();
    if (id)
      void app.api
        .get<OversightView>(`/projects/${id}/oversight`)
        .then(setView)
        .catch(() => setView(null));
  };
  load();
  const calls = () => view()?.calls ?? [];
  const selected = () => calls()[sel()] ?? null;
  const consultTarget = () =>
    app.selectedAgent() ?? app.state().snapshot?.agents.find((a) => a.status === "working")?.id ?? null;

  registerScreenKeys("advisor", (k) => {
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(Math.max(0, calls().length - 1), s + 1));
    else if (k === "r") load();
    else if (k === "c") {
      const a = consultTarget();
      if (!a) app.notify("No working agent to consult for — select one on screen 2.", "warn");
      else
        void app.api
          .post(`/projects/${app.projectId()}/agents/${a}/consult`, { topic: "debugging" })
          .then(() => app.notify(`Asked ${a} to consult the advisor.`, "info"))
          .catch((e) => app.notify(String(e), "warn"));
    } else return false;
    return true;
  });

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title={`Consultations (${calls().length})`} width={62}>
        <text fg={t().muted}>{budgetLine(view())}</text>
        <Table<Consultation>
          theme={t()}
          selected={sel()}
          rows={calls()}
          maxRows={12}
          empty="No consultations yet — agents ask when stuck; the supervisor sends them after a loop."
          columns={[
            { title: "agent", width: 12, get: (c) => c.agentId },
            { title: "topic", width: 13, get: (c) => c.topic },
            { title: "task", width: 8, get: (c) => c.taskId ?? "—" },
            { title: "cost", width: 8, get: (c) => formatUsd(c.costUsd) },
            { title: "diagnosis", width: 18, get: (c) => c.advice?.diagnosis ?? "—" },
          ]}
        />
        <Show when={selected()} fallback={null}>
          {(c: () => Consultation) => (
            <box flexDirection="column">
              <text fg={t().fg}>{c().advice?.diagnosis ?? "(no advice recorded)"}</text>
              <For each={(c().advice?.rootCauseHypotheses ?? []).slice(0, 3)}>
                {(h) => <text fg={t().muted}>{`· (${h.confidence}) ${h.hypothesis}`}</text>}
              </For>
              <For each={(c().advice?.recommendedSteps ?? []).slice(0, 5)}>
                {(s, i) => <text fg={t().info}>{`${i() + 1}. ${s}`}</text>}
              </For>
            </box>
          )}
        </Show>
      </Panel>
      <Panel theme={t()} title="Supervisor" flexGrow={1}>
        <Show
          when={(view()?.alerts ?? []).length}
          fallback={
            <EmptyState
              theme={t()}
              message="No detector has fired."
              hint="loop · stall · burn · chatter · scope · drift"
            />
          }
        >
          <For each={(view()?.alerts ?? []).slice(0, 20)}>
            {(a) => (
              <box flexDirection="row" gap={1}>
                <Badge
                  theme={t()}
                  text={a.detector}
                  tone={a.severity === "critical" ? "danger" : a.severity === "warn" ? "warn" : "info"}
                />
                <text fg={t().fg}>{`${a.agentId ?? ""}${a.taskId ? ` ${a.taskId}` : ""} ${a.message}`.trim()}</text>
                <Show when={a.action}>
                  <text fg={t().muted}>{`→ ${a.action}`}</text>
                </Show>
              </box>
            )}
          </For>
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["j/k", "consultation"],
            ["c", "consult now"],
            ["r", "refresh"],
          ]}
        />
      </Panel>
    </box>
  );
}
