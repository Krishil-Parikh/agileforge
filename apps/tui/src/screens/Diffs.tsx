// Screen 10 Diff viewer (design §6.10): all live code changes, attributed to agent and task.
// Live diffs come from tool results' details.unifiedDiff — never reconstructed from model text.
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { DiffView, hunkStarts, parseUnified } from "../components/DiffView.tsx";
import { EmptyState, KeyHints, Panel } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { colorForAgentId } from "../theme/agent-colors.ts";
import { clock, trunc } from "../util/format.ts";

export function Diffs(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [sel, setSel] = createSignal(0);
  const [offset, setOffset] = createSignal(0);
  const [agentFilter, setAgentFilter] = createSignal<string | null>(null);
  const diffs = () => [...app.state().diffs].reverse().filter((d) => !agentFilter() || d.agentId === agentFilter());
  const current = () => diffs()[sel()];
  registerScreenKeys("diffs", (k) => {
    if (k === "up" || k === "k") {
      setSel((s) => Math.max(0, s - 1));
      setOffset(0);
    } else if (k === "down" || k === "j") {
      setSel((s) => Math.min(diffs().length - 1, s + 1));
      setOffset(0);
    } else if (k === "n" || k === "]") {
      const hs = hunkStarts(parseUnified(current()?.diff ?? ""));
      setOffset((o) => hs.find((h) => h > o) ?? o);
    } else if (k === "N" || k === "[") {
      const hs = hunkStarts(parseUnified(current()?.diff ?? ""));
      setOffset((o) => [...hs].reverse().find((h) => h < o) ?? 0);
    } else if (k === "a") setAgentFilter((f) => (f ? null : (current()?.agentId ?? null)));
    else return false;
    return true;
  });
  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title="Changed files" width={42}>
        <Show when={diffs().length} fallback={<EmptyState theme={t()} message="No code changes yet." />}>
          <For each={diffs().slice(0, Math.max(5, dims().height - 14))}>
            {(d, i) => (
              <text bg={i() === sel() ? t().selection : undefined}>
                <span style={{ fg: colorForAgentId(d.agentId) }}>{"● "}</span>
                <span style={{ fg: t().fg }}>{trunc(d.path, 22)}</span>
                <span style={{ fg: t().ok }}>{` +${d.added}`}</span>
                <span style={{ fg: t().danger }}>{` −${d.removed}`}</span>
                <span style={{ fg: t().muted }}>{` ${clock(d.ts)}`}</span>
              </text>
            )}
          </For>
        </Show>
      </Panel>
      <Panel
        theme={t()}
        title={current() ? `${current()!.path} · ${current()!.agentId ?? "?"} · ${current()!.taskId ?? ""}` : "Diff"}
        flexGrow={1}
        bottomTitle="j/k file · n/N hunk · a by agent"
      >
        <Show when={current()} fallback={<text fg={t().muted}>Select a change.</text>}>
          <DiffView
            theme={t()}
            diff={current()!.diff}
            width={dims().width - 70}
            maxLines={Math.max(5, dims().height - 14)}
            offset={offset()}
          />
        </Show>
      </Panel>
      <Show when={false}>
        <KeyHints theme={t()} hints={[]} />
      </Show>
    </box>
  );
}
