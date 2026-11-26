// Screen 08 Mission control (design §6.8, plan P9-14): project tiles, the team table, the sprint DAG and an
// inspector for the selected task. Home after docs approval; reads only the store snapshot + events.
import type { TaskView } from "@agileforge/events";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { contractEdges, type DagNode, dagLines, type LaneNode, laneLines } from "../components/DagView.ts";
import { Badge, EmptyState, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { agentColor } from "../theme/agent-colors.ts";
import { formatTokens, formatUsd } from "../util/format.ts";

const tile = (label: string, value: string, tone: "ok" | "warn" | "info" | "danger" | "muted" = "muted") => ({
  label,
  value,
  tone,
});

export function MissionControl(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [sel, setSel] = createSignal(0);
  const tasks = () => app.state().snapshot?.tasks ?? [];
  const agents = () => app.state().snapshot?.agents ?? [];
  const proj = () => app.state().snapshot?.project;

  const dagNodes = (): DagNode[] =>
    tasks().map((x) => ({ id: x.id, title: x.title, dependsOn: x.dependsOn, stage: x.stage }));
  const selected = () => tasks()[sel()] ?? null;
  // P10-14: parallel lanes side by side once the sprint has more than one lane, plus contract edges.
  const laneNodes = (): LaneNode[] =>
    tasks().map((x) => ({
      id: x.id,
      title: x.title,
      dependsOn: x.dependsOn,
      stage: x.stage,
      lane: x.lane,
      contracts: Array.isArray(x.spec?.contracts) ? (x.spec.contracts as string[]) : [],
    }));
  const parallel = () => new Set(tasks().map((x) => x.lane ?? "unassigned")).size > 1;
  const edges = () => contractEdges(laneNodes(), app.state().snapshot?.contracts ?? []);

  registerScreenKeys("mission", (k) => {
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(tasks().length - 1, s + 1));
    else if (k === "4") app.navigate("board");
    else if (k === "2") app.navigate("agents");
    else if (k === "a") app.navigate("approvals");
    else return false;
    return true;
  });

  const done = () => tasks().filter((x) => x.stage === "done").length;
  const blocked = () => tasks().filter((x) => x.stage === "blocked").length;
  const running = () => tasks().filter((x) => ["working", "merging", "qa_testing"].includes(x.stage)).length;
  const spent = () => agents().reduce((a, x) => a + (x.costUsd ?? 0), 0);
  const tiles = () => [
    tile("phase", proj()?.phase ?? "-", "info"),
    tile("badge", proj()?.badge ?? "-", proj()?.needsRecovery ? "danger" : "muted"),
    tile("tasks", `${done()}/${tasks().length} done`, done() === tasks().length && tasks().length ? "ok" : "muted"),
    tile("running", String(running()), running() ? "info" : "muted"),
    tile("blocked", String(blocked()), blocked() ? "warn" : "muted"),
    tile("cost", `${formatUsd(spent())} / ${proj()?.budgetUsd ?? "?"}`, "muted"),
    tile("approvals", String(proj()?.pendingApprovals ?? 0), proj()?.pendingApprovals ? "warn" : "muted"),
  ];

  return (
    <box flexDirection="column" flexGrow={1} gap={1}>
      <box flexDirection="row" gap={1}>
        <For each={tiles()}>
          {(x) => (
            <Panel theme={t()} title={x.label} width={Math.max(12, x.label.length + 4)}>
              <text
                fg={
                  x.tone === "warn"
                    ? t().warn
                    : x.tone === "danger"
                      ? t().danger
                      : x.tone === "info"
                        ? t().accent
                        : t().fg
                }
              >
                {x.value}
              </text>
            </Panel>
          )}
        </For>
      </box>
      <box flexDirection="row" gap={1} flexGrow={1}>
        <Panel theme={t()} title={`Team (${agents().length})`} width={46}>
          <Table
            theme={t()}
            rows={agents()}
            empty="No agents yet."
            columns={[
              { title: "agent", width: 14, get: (a) => a.id, color: (a) => agentColor(a.role, a.lane) },
              { title: "role", width: 12, get: (a) => a.role },
              { title: "tokens", width: 8, get: (a) => formatTokens(a.tokensIn + a.tokensOut) },
              { title: "$", width: 7, get: (a) => formatUsd(a.costUsd ?? 0) },
            ]}
          />
          <KeyHints
            theme={t()}
            hints={[
              ["j/k", "task"],
              ["4", "board"],
              ["2", "agents"],
              ["a", "approvals"],
            ]}
          />
        </Panel>
        <Panel theme={t()} title="Sprint DAG" flexGrow={1}>
          <Show
            when={tasks().length}
            fallback={
              <EmptyState theme={t()} message="No sprint yet — plan starts after docs approval." hint="5 Documents" />
            }
          >
            <For each={parallel() ? laneLines(laneNodes(), 96) : dagLines(dagNodes(), 96)}>
              {(line) => <text fg={line.startsWith("──") ? t().accent : t().fg}>{line}</text>}
            </For>
            <Show when={edges().length}>
              <For each={edges()}>
                {(line) => <text fg={line.includes(" broken") ? t().danger : t().info}>{line}</text>}
              </For>
            </Show>
            <text fg={t().muted}>
              {"✓ done   ▶ working   ⇉ merging   ⚗ qa   ○ queued   ✗ blocked   ⊘ canceled   ↖ cross-lane dep"}
            </text>
          </Show>
        </Panel>
        <Panel theme={t()} title="Inspector" width={38}>
          <Show when={selected()} fallback={<text fg={t().muted}>Select a task (j/k).</text>}>
            {(task: () => TaskView) => (
              <box flexDirection="column" gap={1}>
                <text fg={t().fg}>{task().id}</text>
                <text fg={t().muted}>{task().title}</text>
                <box flexDirection="row" gap={1}>
                  <Badge
                    theme={t()}
                    text={task().stage}
                    tone={task().stage === "done" ? "ok" : task().stage === "blocked" ? "danger" : "info"}
                  />
                  <text fg={t().muted}>{`lane ${task().lane ?? "-"}`}</text>
                </box>
                <text fg={t().muted}>{`deps: ${task().dependsOn.join(", ") || "none"}`}</text>
                <text fg={t().muted}>{`branch: ${task().branch ?? "—"}`}</text>
                <text fg={t().muted}>{`attempts: ${task().attempts}`}</text>
                <Show when={task().spec?.acceptance}>
                  <For each={(task().spec?.acceptance ?? []) as string[]}>{(a) => <text fg={t().fg}>- {a}</text>}</For>
                </Show>
              </box>
            )}
          </Show>
        </Panel>
      </box>
    </box>
  );
}
