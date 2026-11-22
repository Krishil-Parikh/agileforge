// Screen 17 Checkpoint timeline (design §6.17): pick any point and restart from it (always a fork).
import type { CheckpointView } from "@agileforge/events";
import { useTerminalDimensions } from "@opentui/solid";
import { createEffect, createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { EmptyState, KeyHints, Panel } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { clock, shortSha, trunc } from "../util/format.ts";

interface Preview {
  laterCheckpoints: number;
  merges: number;
  tasksTouched: number;
  documents: number;
  events: number;
}

/** Current timeline first (newest at the bottom), then other timelines grouped as forks. */
export function groupTimelines(
  list: CheckpointView[],
  current: string,
): { current: CheckpointView[]; forks: Record<string, CheckpointView[]> } {
  const sorted = [...list].sort((a, b) => a.createdAt - b.createdAt);
  const forks: Record<string, CheckpointView[]> = {};
  for (const c of sorted) {
    if (c.timelineId === current) continue;
    const list = forks[c.timelineId] ?? [];
    list.push(c);
    forks[c.timelineId] = list;
  }
  // A fork's current timeline also inherits every checkpoint before the fork point (they are its history).
  return { current: sorted.filter((c) => c.timelineId === current || !forks[current]), forks };
}

export function Timeline(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [sel, setSel] = createSignal(0);
  const [preview, setPreview] = createSignal<Preview | null>(null);
  const [confirming, setConfirming] = createSignal(false);
  const all = () => [...(app.state().snapshot?.checkpoints ?? [])].sort((a, b) => b.createdAt - a.createdAt);
  const cur = () => all()[sel()];
  const timelineId = () => app.state().snapshot?.project.timelineId ?? "";

  createEffect(() => {
    const c = cur();
    if (!c || !app.projectId()) return;
    void app.api
      .get<Preview>(`/projects/${app.projectId()}/restart/preview?checkpointId=${c.id}`)
      .then(setPreview)
      .catch(() => setPreview(null));
  });

  registerScreenKeys("timeline", (k) => {
    if (confirming()) {
      if (k === "y" || k === "return" || k === "enter") {
        const c = cur();
        setConfirming(false);
        if (!c) return true;
        app.notify(`restarting from ${c.label}…`);
        void app.api
          .post(`/projects/${app.projectId()}/restart`, { checkpointId: c.id, confirm: c.label.split(/\s+/)[0] })
          .then(() => app.refetchSnapshot())
          .then(() => app.notify("forked — new timeline created; press space to resume"))
          .catch((e) => app.notify(String(e), "error"));
      } else setConfirming(false);
      return true;
    }
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(all().length - 1, s + 1));
    else if (k === "R") setConfirming(true);
    else if (k === "m")
      void app.api
        .post(`/projects/${app.projectId()}/checkpoints`, { label: "Manual checkpoint" })
        .catch((e) => app.notify(String(e), "error"));
    else return false;
    return true;
  });

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title="Checkpoints" flexGrow={1}>
        <Show
          when={all().length}
          fallback={
            <EmptyState
              theme={t()}
              message="No checkpoints yet — they are taken at every meeting, merge and approval."
              hint="m manual checkpoint"
            />
          }
        >
          <For each={all().slice(0, Math.max(5, dims().height - 14))}>
            {(c, i) => (
              <text bg={i() === sel() ? t().selection : undefined}>
                <span style={{ fg: c.timelineId === timelineId() ? t().special : t().muted }}>
                  {c.timelineId === timelineId() ? "📍 " : "⑂ "}
                </span>
                <span style={{ fg: t().fg }}>{trunc(c.label, 34).padEnd(35)}</span>
                <span style={{ fg: t().muted }}>{`${c.kind.padEnd(22)} ${clock(c.createdAt)}`}</span>
              </text>
            )}
          </For>
        </Show>
      </Panel>
      <Panel theme={t()} title="Inspector" width={48}>
        <Show when={cur()} fallback={<text fg={t().muted}>Select a checkpoint.</text>}>
          {(c: () => CheckpointView) => (
            <box flexDirection="column" gap={1}>
              <text fg={t().fg}>{c().label}</text>
              <text fg={t().muted}>{`event #${c().eventSeq} · integrated ${shortSha(c().integratedSha)}`}</text>
              <text
                fg={t().muted}
              >{`timeline ${c().timelineId.slice(-8)}${c().timelineId === timelineId() ? " (current)" : " (fork)"}`}</text>
              <Show when={preview()}>
                {(p: () => Preview) => (
                  <box flexDirection="column">
                    <text fg={t().warn}>Restarting here discards on this timeline:</text>
                    <text
                      fg={t().fg}
                    >{`${p().merges} merges · ${p().tasksTouched} task changes · ${p().documents} docs`}</text>
                    <text fg={t().fg}>{`${p().laterCheckpoints} later checkpoints · ${p().events} events`}</text>
                    <text fg={t().muted}>Nothing is deleted: the current timeline stays browsable.</text>
                  </box>
                )}
              </Show>
              <Show when={confirming()}>
                <text fg={t().danger}>{`Restart from "${c().label}"? y to confirm, any other key cancels`}</text>
              </Show>
            </box>
          )}
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["R", "restart (fork)"],
            ["m", "manual"],
            ["j/k", "select"],
          ]}
        />
      </Panel>
    </box>
  );
}
