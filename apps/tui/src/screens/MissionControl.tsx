// Screen 08 Mission control (design §6.8, plan P9-14): project tiles, the team table, the sprint DAG and an
// inspector for the selected task. Home after docs approval; reads only the store snapshot + events.
import type { TaskView } from "@agileforge/events";
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { contractEdges, type DagNode, dagLines, type LaneNode, laneLines } from "../components/DagView.ts";
import { Badge, EmptyState, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { agentColor } from "../theme/agent-colors.ts";
import { borderProps } from "../theme/display.ts";
import { formatTokens, formatUsd, phaseLabel } from "../util/format.ts";

const tile = (label: string, value: string, tone: "ok" | "warn" | "info" | "danger" | "muted" = "muted") => ({
  label,
  value,
  tone,
});

export function MissionControl(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [sel, setSel] = createSignal(0);
  const dims = useTerminalDimensions();
  // The DAG gets what is left beside nav (22), team (42) and inspector (32) panels and their borders.
  const dagWidth = () => Math.max(30, dims().width - 22 - 42 - 32 - 10);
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

  const waiting = () => {
    const evs = app.state().events;
    for (let i = evs.length - 1; i >= 0; i--) {
      const e = evs[i]!;
      if (e.type === "project.phase_changed") return null;
      if (e.type === "project.waiting") return e.payload as { reason: string; hint: string };
    }
    return null;
  };
  const done = () => tasks().filter((x) => x.stage === "done").length;
  const blocked = () => tasks().filter((x) => x.stage === "blocked").length;
  const running = () => tasks().filter((x) => ["working", "merging", "qa_testing"].includes(x.stage)).length;
  const spent = () => agents().reduce((a, x) => a + (x.costUsd ?? 0), 0);
  const tiles = () => [
    tile("phase", phaseLabel(proj()?.phase), "info"),
    tile("tasks", `${done()}/${tasks().length} done`, done() === tasks().length && tasks().length ? "ok" : "muted"),
    tile("running", String(running()), running() ? "info" : "muted"),
    tile("blocked", String(blocked()), blocked() ? "warn" : "muted"),
    tile("cost", `${formatUsd(spent())} of ${formatUsd(proj()?.budgetUsd ?? 0)}`, "muted"),
    tile("approvals", String(proj()?.pendingApprovals ?? 0), proj()?.pendingApprovals ? "warn" : "muted"),
  ];

  return (
    <box flexDirection="column" flexGrow={1} gap={1}>
      {/* One status strip instead of seven tiny boxes: reads at any width, never wraps a value. */}
      <box
        flexDirection="row"
        border
        {...borderProps()}
        borderColor={t().border}
        paddingLeft={1}
        paddingRight={1}
        gap={3}
      >
        <For each={tiles()}>
          {(x) => (
            <text flexShrink={0}>
              <span style={{ fg: t().muted }}>{`${x.label} `}</span>
              <span
                style={{
                  fg:
                    x.tone === "warn"
                      ? t().warn
                      : x.tone === "danger"
                        ? t().danger
                        : x.tone === "info"
                          ? t().accent
                          : x.tone === "ok"
                            ? t().ok
                            : t().fg,
                }}
              >
                {x.value}
              </span>
            </text>
          )}
        </For>
      </box>
      <Show when={waiting()}>
        {(w: () => { reason: string; hint: string }) => (
          <box border {...borderProps()} borderColor={t().warn} paddingLeft={1} paddingRight={1}>
            <text>
              <span style={{ fg: t().warn }}>{"⏸ Waiting for you: "}</span>
              <span style={{ fg: t().fg }}>{w().reason}</span>
              <span style={{ fg: t().muted }}>{`  ·  ${w().hint}`}</span>
            </text>
          </box>
        )}
      </Show>
      <box flexDirection="row" gap={1} flexGrow={1}>
        <Panel theme={t()} title={`Team (${agents().length})`} width={42}>
          <Table
            theme={t()}
            rows={agents()}
            empty="No agents yet."
            columns={[
              { title: "agent", width: 13, get: (a) => a.id, color: (a) => agentColor(a.role, a.lane) },
              { title: "role", width: 10, get: (a) => a.role },
              { title: "tokens", width: 6, get: (a) => formatTokens(a.tokensIn + a.tokensOut) },
              { title: "cost", width: 6, get: (a) => formatUsd(a.costUsd ?? 0) },
            ]}
          />
          <KeyHints
            theme={t()}
            hints={[
              ["j/k", "task"],
              ["4", "board"],
              ["a", "approvals"],
            ]}
          />
        </Panel>
        <Panel theme={t()} title="Sprint DAG" flexGrow={1} basis={0}>
          <Show
            when={tasks().length}
            fallback={
              <EmptyState theme={t()} message="No sprint yet — plan starts after docs approval." hint="5 Documents" />
            }
          >
            <For each={parallel() ? laneLines(laneNodes(), dagWidth()) : dagLines(dagNodes(), dagWidth())}>
              {(line) => <text fg={line.startsWith("──") ? t().accent : t().fg}>{line}</text>}
            </For>
            <Show when={edges().length}>
              <For each={edges()}>
                {(line) => <text fg={line.includes(" broken") ? t().danger : t().info}>{line}</text>}
              </For>
            </Show>
            <text fg={t().muted}>{"✓ done  ▶ working  ⇉ merging  ⚗ qa  ○ queued  ✗ blocked  ⊘ canceled"}</text>
          </Show>
        </Panel>
        <Panel theme={t()} title="Inspector" width={32}>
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
