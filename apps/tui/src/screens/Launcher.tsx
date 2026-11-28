// Screen 01 — Launcher (design §6.1): daemon status, all projects, attention box for recovery.
import type { ProjectSummary } from "@agileforge/events";
import { TextAttributes } from "@opentui/core";
import { createSignal, For, onMount, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { ago, formatUsd, phaseLabel } from "../util/format.ts";

export function Launcher(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [sel, setSel] = createSignal(0);
  const recovery = () => app.projects().filter((p) => p.needsRecovery);

  onMount(() => void app.refreshProjects());
  registerScreenKeys("launcher", (k) => {
    const ps = app.projects();
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(ps.length - 1, s + 1));
    else if (k === "return" || k === "enter" || k === "o" || k === "r") {
      const p = ps[sel()];
      if (p) void app.openProject(p.id).catch((e) => app.notify(String(e), "error"));
    } else if (k === "n") app.navigate("wizard");
    else if (k === "R" || k === "T" || k === "I") {
      // Attention box (design §6.1): R resume safely · T restart from a checkpoint · I inspect what happened.
      const p = recovery()[0];
      if (!p) return false;
      if (k === "R")
        void app.api
          .post(`/projects/${p.id}/resume`, {})
          .then(() => app.refreshProjects())
          .then(() => app.notify(`resumed ${p.name}`))
          .catch((e) => app.notify(String(e), "error"));
      else void app.openProject(p.id).then(() => app.navigate(k === "T" ? "timeline" : "mission"));
    } else if (k === "d") {
      void app.refreshEnv(true);
      app.navigate("environment");
    } else if (k === "t") {
      const p = ps[sel()];
      if (p) void app.openProject(p.id).then(() => app.navigate("timeline"));
    } else return false;
    return true;
  });

  return (
    <box flexDirection="column" flexGrow={1} padding={1} gap={1}>
      <text attributes={TextAttributes.BOLD} fg={t().accent}>
        ◆ virtualpod
      </text>
      <text
        fg={t().muted}
      >{`daemon ${app.online() ? "● connected" : "○ unreachable — start it with `virtualpod daemon start` (log: ~/.agileforge/logs/daemon.log)"} · ${app.api.endpoint.url}`}</text>
      <Show when={recovery().length > 0}>
        <Panel theme={t()} title="Attention">
          <For each={recovery()}>
            {(p) => (
              <text>
                <span style={{ fg: t().danger }}>{"⚑ "}</span>
                <span
                  style={{ fg: t().fg }}
                >{`${p.name}: recovery required — ${p.recoverySummary ?? "daemon restarted mid-task"}`}</span>
              </text>
            )}
          </For>
          <KeyHints
            theme={t()}
            hints={[
              ["R", "resume safely"],
              ["T", "restart from checkpoint"],
              ["I", "inspect"],
            ]}
          />
        </Panel>
      </Show>
      <Panel theme={t()} title="Projects" flexGrow={1}>
        <Show
          when={app.projects().length > 0}
          fallback={
            <box flexDirection="column" paddingTop={1} gap={1}>
              <text attributes={TextAttributes.BOLD} fg={t().fg}>
                Create your first project
              </text>
              <text fg={t().muted}>
                Give virtualpod a problem statement, and optionally code, documents and datasets.
              </text>
              <KeyHints
                theme={t()}
                hints={[
                  ["n", "new project"],
                  ["d", "doctor"],
                ]}
              />
            </box>
          }
        >
          <Table<ProjectSummary>
            theme={t()}
            selected={sel()}
            rows={app.projects()}
            columns={[
              { title: "project", width: 24, get: (p) => p.name },
              { title: "phase", width: 16, get: (p) => phaseLabel(p.phase) },
              {
                title: "state",
                width: 11,
                get: (p) => p.badge,
                color: (p) => (p.badge === "RECOVERY" ? t().danger : p.badge === "PAUSED" ? t().warn : t().ok),
              },
              { title: "last activity", width: 14, get: (p) => ago(p.lastActivity) },
              { title: "spend", width: 16, get: (p) => `${formatUsd(p.spentUsd)}/${formatUsd(p.budgetUsd)}` },
              {
                title: "⚑",
                width: 3,
                get: (p) => String(p.pendingApprovals),
                color: (p) => (p.pendingApprovals ? t().danger : t().muted),
              },
            ]}
          />
        </Show>
      </Panel>
      <KeyHints
        theme={t()}
        hints={[
          ["n", "new"],
          ["o", "open"],
          ["r", "resume"],
          ["t", "restart from checkpoint"],
          ["d", "doctor"],
          ["q", "quit"],
        ]}
      />
      <Show when={!app.online()}>
        <Badge theme={t()} text="OFFLINE" tone="danger" />
      </Show>
    </box>
  );
}
