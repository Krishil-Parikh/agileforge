// Screen 13 Git & integration (design §6.13, plan P9-17): the health of `integrated`, per-worktree
// ahead/behind (▸ markers), the live merge queue (one at a time, §17.2), recent conflicts and the shadow-ref
// checkpoint count. Pure helpers keep it testable.

import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, EmptyState, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";

export interface GitView {
  integratedSha: string | null;
  worktrees: { agent: string; branch: string; path: string; ahead: number; behind: number }[];
  behindCount: number;
  queue: {
    current: { taskId: string; branch: string; attempts: number } | null;
    queue: { taskId: string; agentId: string; position: number }[];
  };
  conflicts: { taskId: string; files: string[] }[];
  shadowRefs: number;
}

/** "▸" per commit behind, capped; empty when aligned. */
export const behindGlyphs = (n: number, cap = 6): string =>
  n <= 0 ? "" : "▸".repeat(Math.min(n, cap)) + (n > cap ? `+${n - cap}` : "");

export function rebaseHint(w: { behind: number; ahead: number }): string {
  if (w.behind <= 0) return "up to date";
  if (w.ahead === 0) return "fast-forwardable";
  return `rebase ${w.behind} behind`;
}

export function GitIntegration(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [view, setView] = createSignal<GitView | null>(null);
  const load = () => {
    const id = app.projectId();
    if (id)
      void app.api
        .get<GitView>(`/projects/${id}/git`)
        .then(setView)
        .catch(() => setView(null));
  };
  load();
  registerScreenKeys("git", (k) => {
    if (k === "r") load();
    else if (k === "6") app.navigate("diffs");
    else return false;
    return true;
  });

  const queueRows = () =>
    [
      view()?.queue.current ? { ...view()!.queue.current!, agentId: "—", position: 0 } : null,
      ...(view()?.queue.queue ?? []),
    ].filter((x): x is { taskId: string; position: number; agentId: string; attempts?: number } => !!x);

  return (
    <box flexDirection="column" flexGrow={1} gap={1}>
      <box flexDirection="row" gap={1}>
        <Panel theme={t()} title="integrated" width={34}>
          <text fg={view()?.integratedSha ? t().ok : t().warn}>{view()?.integratedSha?.slice(0, 10) ?? "missing"}</text>
          <box flexDirection="row" gap={1}>
            <Badge
              theme={t()}
              text={`worktrees behind: ${view()?.behindCount ?? 0}`}
              tone={view()?.behindCount ? "warn" : "ok"}
            />
            <Badge theme={t()} text={`shadow refs: ${view()?.shadowRefs ?? 0}`} tone="muted" />
          </box>
        </Panel>
        <Panel theme={t()} title="Merge queue" flexGrow={1}>
          <Show
            when={queueRows().length}
            fallback={
              <text fg={t().muted}>Empty — nothing is merging; candidates pass QA before integrated moves.</text>
            }
          >
            <For each={queueRows()}>
              {(q) => (
                <text fg={q.position === 0 ? t().accent : t().fg}>
                  {q.position === 0
                    ? `⇉ ${q.taskId} (in ${q.attempts ?? 1} attempt)`
                    : `${q.position}. ${q.taskId} (${q.agentId})`}
                </text>
              )}
            </For>
          </Show>
        </Panel>
      </box>
      <Panel theme={t()} title={`Worktrees (${view()?.worktrees.length ?? 0})`} flexGrow={1}>
        <Show
          when={view()?.worktrees.length}
          fallback={
            <EmptyState theme={t()} message="No agent worktrees yet — they appear when tasks start." hint="4 Board" />
          }
        >
          <Table
            theme={t()}
            rows={view()?.worktrees ?? []}
            columns={[
              { title: "agent", width: 14, get: (w) => w.agent },
              { title: "branch", width: 28, get: (w) => w.branch },
              { title: "ahead", width: 6, get: (w) => String(w.ahead) },
              {
                title: "behind",
                width: 10,
                get: (w) => behindGlyphs(w.behind) || "0",
                color: (w) => (w.behind ? t().warn : t().fg),
              },
              { title: "", width: 22, get: (w) => rebaseHint(w), color: (w) => (w.behind ? t().warn : t().muted) },
            ]}
          />
        </Show>
      </Panel>
      <Show when={view()?.conflicts.length}>
        <Panel theme={t()} title={`Recent conflicts (${view()!.conflicts.length})`} width={70}>
          <For each={view()!.conflicts.slice(-Math.max(2, dims().height - 26))}>
            {(c) => <text fg={t().danger}>{`${c.taskId}: ${c.files.join(", ")}`}</text>}
          </For>
        </Panel>
      </Show>
      <KeyHints
        theme={t()}
        hints={[
          ["r", "refresh"],
          ["6", "diffs"],
        ]}
      />
    </box>
  );
}
