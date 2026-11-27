// Screen 18 Approvals (design §6.18): every human decision in one queue — pending first, then history.
import type { ApprovalView } from "@agileforge/events";
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { ApprovalCard } from "../components/ApprovalCard.tsx";
import { EmptyState, KeyHints, Panel } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { trunc } from "../util/format.ts";

export function sortApprovals(list: ApprovalView[]): ApprovalView[] {
  return [...list].sort(
    (a, b) => Number(b.status === "pending") - Number(a.status === "pending") || b.createdAt - a.createdAt,
  );
}

export function Approvals(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [sel, setSel] = createSignal(0);
  const [opt, setOpt] = createSignal(0);
  const list = () => sortApprovals(app.state().snapshot?.approvals ?? []);
  const cur = () => list()[sel()];
  const options = () => (cur()?.payload.options as Array<{ id: string }> | undefined) ?? [];

  const decide = (decision: "approved" | "rejected" | "skipped" | "answered", response?: Record<string, unknown>) => {
    const a = cur();
    if (!a || a.status !== "pending") return;
    void app.api
      .post(`/projects/${app.projectId()}/approvals/${a.id}`, { decision, ...(response ? { response } : {}) })
      .then(() => app.notify(`${decision}: ${a.title}`))
      .catch((e) => app.notify(String(e), "error"));
  };

  registerScreenKeys("approvals", (k) => {
    if (k === "up" || k === "k") {
      setSel((s) => Math.max(0, s - 1));
      setOpt(0);
    } else if (k === "down" || k === "j") {
      setSel((s) => Math.min(list().length - 1, s + 1));
      setOpt(0);
    } else if (/^[1-9]$/.test(k) && options().length) setOpt(Math.min(options().length - 1, Number(k) - 1));
    else if (k === "a" || k === "return" || k === "enter") {
      const o = options()[opt()];
      if (o) decide(o.id === "skip" ? "skipped" : "approved", { option: o.id });
      else decide("approved");
    } else if (k === "r") decide("rejected");
    else if (k === "s") decide("skipped", { option: "skip" });
    else if (k === "g") app.notify("type guidance with :daemon <text> — answered approvals carry your text", "info");
    else return false;
    return true;
  });

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title="Queue" width={46}>
        <Show
          when={list().length}
          fallback={<EmptyState screen="approvals" theme={t()} message="Nothing needs you right now." />}
        >
          <For each={list().slice(0, Math.max(5, dims().height - 14))}>
            {(a, i) => (
              <text bg={i() === sel() ? t().selection : undefined}>
                <span
                  style={{ fg: a.status === "pending" ? t().danger : a.status === "approved" ? t().ok : t().muted }}
                >
                  {a.status === "pending" ? "⚑ " : a.status === "approved" ? "✓ " : "✗ "}
                </span>
                <span style={{ fg: t().fg }}>{trunc(a.title, 40)}</span>
              </text>
            )}
          </For>
        </Show>
      </Panel>
      <Panel theme={t()} title="Request" flexGrow={1}>
        <Show when={cur()} fallback={<text fg={t().muted}>Select a request.</text>}>
          <ApprovalCard theme={t()} a={cur()!} width={dims().width - 80} selectedOption={opt()} />
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["a", "approve"],
            ["r", "reject"],
            ["s", "skip"],
            ["1-4", "option"],
            ["g", "guidance"],
          ]}
        />
      </Panel>
    </box>
  );
}
