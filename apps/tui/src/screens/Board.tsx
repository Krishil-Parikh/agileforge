// Screen 11 Sprint board (design §6.11, plan P9-15): kanban columns per stage, DAG view (shared DagView) and
// a list view, cycled with v. Planning edits (phase sprint_planning): `>` moves the selected backlog task into
// the plan, `<` moves it out. Task control: r retry, x cancel, R reassign (to the next developer seat).
import type { TaskView } from "@agileforge/events";
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { dagLines } from "../components/DagView.ts";
import { Badge, EmptyState, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { phaseLabel } from "../util/format.ts";

const COLUMNS = [
  ["queued", ["working_queued"]],
  ["working", ["working"]],
  ["merge/qa", ["merging", "qa_testing"]],
  ["blocked", ["needs_human_answer", "needs_human_review", "blocked"]],
  ["done", ["done", "canceled"]],
] as const;

export function Board(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [view, setView] = createSignal<"kanban" | "dag" | "list">("kanban");
  const [sel, setSel] = createSignal(0);
  // /tasks includes the backlog; until it answers (or while offline) show the snapshot's tasks (§7.5).
  const [fetched, setTasks] = createSignal<TaskView[] | null>(null);
  const tasks = () => fetched() ?? app.state().snapshot?.tasks ?? [];
  const [plan, setPlan] = createSignal<{ taskIds: string[] } | null>(null);

  const load = () => {
    const id = app.projectId();
    if (!id) return;
    void app.api
      .get<{ tasks: TaskView[] }>(`/projects/${id}/tasks`)
      .then((r) => setTasks(r.tasks))
      .catch(() => undefined);
  };
  load();
  const phase = () => app.state().snapshot?.project.phase ?? "";
  const planned = () =>
    new Set(
      tasks()
        .filter((x) => x.sprintId)
        .map((x) => x.id),
    );
  const selTask = () => tasks()[sel()] ?? null;

  const act = (path: string, body: Record<string, unknown> = {}) => {
    const id = app.projectId();
    const task = selTask();
    if (!id || !task) return;
    void app.api
      .post(`/projects/${id}/tasks/${task.id}/${path}`, body)
      .then(load)
      .catch((e) => app.notify(String(e), "warn"));
  };

  registerScreenKeys("board", (k) => {
    if (k === "v") setView((v) => (v === "kanban" ? "dag" : v === "dag" ? "list" : "kanban"));
    else if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(Math.max(0, tasks().length - 1), s + 1));
    else if (k === "r") act("retry");
    else if (k === "x") act("cancel");
    else if (k === "R") {
      const devs = (app.state().snapshot?.agents ?? []).filter((a) => a.role === "developer").map((a) => a.id);
      const next =
        devs[(Math.max(0, devs.indexOf(selTask()?.assignedAgentId ?? "")) + 1) % Math.max(1, devs.length)] ?? "";
      if (next) act("reassign", { agentId: next });
      else app.notify("no developer seats to reassign to", "warn");
    } else if (k === ">" || k === "<") {
      const task = selTask();
      const id = app.projectId();
      if (!task || !id) return true;
      const inPlan = planned().has(task.id);
      if ((k === ">") === inPlan) {
        app.notify(k === ">" ? "task already in the sprint" : "task not in this sprint", "warn");
        return true;
      }
      void app.api
        .post(`/projects/${id}/plan`, { action: k === ">" ? "add" : "remove", taskId: task.id })
        .then(() => {
          app.notify(`${task.id} ${k === ">" ? "added to" : "removed from"} sprint plan`, "info");
          load();
        })
        .catch((e) => app.notify(String(e), "warn"));
    } else return false;
    return true;
  });

  const stageTone = (s: string): "ok" | "warn" | "danger" | "info" | "muted" =>
    s === "done"
      ? "ok"
      : s === "blocked" || s.startsWith("needs_human")
        ? "danger"
        : s === "working"
          ? "info"
          : "muted";

  return (
    <box flexDirection="column" flexGrow={1} gap={1}>
      <box flexDirection="row" gap={1}>
        <Badge theme={t()} text={view().toUpperCase()} tone="accent" />
        <text fg={t().muted}>{`${tasks().length} tasks · ${planned().size} in sprint · ${phaseLabel(phase())}`}</text>
      </box>
      <Show
        when={tasks().length}
        fallback={
          <EmptyState
            theme={t()}
            message="No tasks yet — the sprint planner writes them after docs approval."
            hint="5 Documents · T Team"
          />
        }
      >
        <Show when={view() === "kanban"}>
          <box flexDirection="row" gap={1} flexGrow={1}>
            <For each={COLUMNS}>
              {([label, stages]) => (
                <Panel
                  theme={t()}
                  title={`${label} (${tasks().filter((x) => (stages as readonly string[]).includes(x.stage)).length})`}
                  flexGrow={1}
                  basis={0}
                >
                  <For each={tasks().filter((x) => (stages as readonly string[]).includes(x.stage))}>
                    {(x) => (
                      <text fg={x.id === selTask()?.id ? t().accent : t().fg}>{`${x.id} ${x.title.slice(0, 16)}`}</text>
                    )}
                  </For>
                </Panel>
              )}
            </For>
          </box>
        </Show>
        <Show when={view() === "dag"}>
          <Panel theme={t()} title="DAG (v to switch)" flexGrow={1}>
            <For
              each={dagLines(
                tasks().map((x) => ({ id: x.id, title: x.title, dependsOn: x.dependsOn, stage: x.stage })),
                dims().width - 8,
              )}
            >
              {(line) => <text fg={t().fg}>{line}</text>}
            </For>
          </Panel>
        </Show>
        <Show when={view() === "list"}>
          <Panel theme={t()} title="List (v to switch)" flexGrow={1}>
            <Table<TaskView>
              theme={t()}
              selected={sel()}
              rows={tasks()}
              columns={[
                { title: "task", width: 8, get: (x) => x.id },
                { title: "title", width: 30, get: (x) => x.title },
                { title: "lane", width: 10, get: (x) => x.lane ?? "—" },
                {
                  title: "stage",
                  width: 12,
                  get: (x) => x.stage,
                  color: (x) => (stageTone(x.stage) === "danger" ? t().danger : x.stage === "done" ? t().ok : t().fg),
                },
                { title: "agent", width: 12, get: (x) => x.assignedAgentId ?? "—" },
                { title: "deps", width: 16, get: (x) => x.dependsOn.join(",") || "—" },
              ]}
            />
          </Panel>
        </Show>
      </Show>
      <KeyHints
        theme={t()}
        hints={[
          ["v", "kanban/dag/list"],
          ["j/k", "select"],
          [">", "add to plan"],
          ["<", "drop from plan"],
          ["r", "retry"],
          ["x", "cancel"],
          ["R", "reassign"],
        ]}
      />
    </box>
  );
}
