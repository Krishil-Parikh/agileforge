// Screen 03 Environment preflight (design §6.3): checks table, summary, the approval card for the selected missing
// item, and a streamed install pane.
import type { EnvCheck } from "@agileforge/events";
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, onMount, Show } from "solid-js";
import type { App } from "../app.ts";
import { ApprovalCard } from "../components/ApprovalCard.tsx";
import { EmptyState, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";

const statusText = (s: string) =>
  s === "ok"
    ? "✓ ok"
    : s === "optional"
      ? "○ optional"
      : s === "degraded"
        ? "◐ degraded"
        : s === "outdated"
          ? "⚠ outdated"
          : "✕ missing";

export function Environment(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [sel, setSel] = createSignal(0);
  onMount(() => void app.refreshEnv());
  const checks = () => app.env()?.checks ?? [];
  const cur = () => checks()[sel()];
  const card = () =>
    (app.state().snapshot?.approvals ?? []).find(
      (a) => a.status === "pending" && a.kind === "env_install" && a.payload.tool === cur()?.id,
    );
  const installOutput = () => {
    const c = card();
    if (!c) return "";
    return [...app.state().tools.values()].find((x) => x.callId === c.id)?.output ?? "";
  };
  const decide = (option: string) => {
    const c = card();
    if (!c) return app.notify("no pending install card for this item — run /env check or start preflight", "warn");
    void app.api
      .post(`/projects/${app.projectId()}/approvals/${c.id}`, {
        decision: option === "skip" ? "skipped" : "approved",
        response: { option },
      })
      .catch((e) => app.notify(String(e), "error"));
  };
  registerScreenKeys("environment", (k) => {
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(checks().length - 1, s + 1));
    else if (k === "i") decide("install");
    else if (k === "s") decide("skip");
    else if (k === "m") decide("manual");
    else if (k === "r") void app.refreshEnv(true);
    else if (k === "p" && app.projectId()) void app.api.post(`/projects/${app.projectId()}/preflight`, {});
    else return false;
    return true;
  });
  const summary = () => {
    const c = checks();
    return `${c.filter((x) => x.status === "ok").length} ok · ${c.filter((x) => ["missing", "outdated", "degraded"].includes(x.status)).length} need attention · ${c.filter((x) => x.status === "optional").length} optional`;
  };
  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title={`Checks · ${summary()}`} flexGrow={1}>
        <Show when={app.env()} fallback={<EmptyState screen="environment" theme={t()} message="Scanning…" />}>
          <Table<EnvCheck>
            theme={t()}
            selected={sel()}
            rows={checks()}
            maxRows={Math.max(5, dims().height - 16)}
            columns={[
              { title: "check", width: 26, get: (c) => c.label },
              { title: "needed", width: 9, get: (c) => c.needed },
              { title: "found", width: 22, get: (c) => (c.found ? `${c.found} ${c.version ?? ""}` : "—") },
              {
                title: "status",
                width: 12,
                get: (c) => statusText(c.status),
                color: (c) =>
                  c.status === "ok"
                    ? t().ok
                    : c.status === "optional"
                      ? t().muted
                      : c.status === "missing"
                        ? t().danger
                        : t().warn,
              },
            ]}
          />
          <text
            fg={t().muted}
          >{`embeddings: ${app.env()?.llm.embedder.tier ?? "?"} ${app.env()?.llm.embedder.model ?? ""}`}</text>
          <For each={app.env()?.llm.providers ?? []}>
            {(p) => (
              <text
                fg={p.available ? t().ok : t().warn}
              >{`${p.available ? "✓" : "○"} ${p.id} ${p.models.slice(0, 4).join(", ")}`}</text>
            )}
          </For>
          <Show when={(app.state().snapshot?.project.degradedModes ?? []).length}>
            <text fg={t().warn}>{`degraded: ${app.state().snapshot?.project.degradedModes.join(", ")}`}</text>
          </Show>
        </Show>
      </Panel>
      <Panel theme={t()} title="Selected" width={Math.min(70, Math.floor(dims().width / 2.4))}>
        <Show
          when={card()}
          fallback={
            <text fg={t().muted}>
              {cur()
                ? `${cur()!.label}: ${statusText(cur()!.status)}${cur()!.detail ? ` — ${cur()!.detail}` : ""}`
                : ""}
            </text>
          }
        >
          <ApprovalCard theme={t()} a={card()!} width={60} />
        </Show>
        <Show when={installOutput()}>
          <Panel theme={t()} title="Install output" height={12}>
            <text fg={t().fg}>{installOutput().split("\n").slice(-9).join("\n")}</text>
          </Panel>
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["i", "install"],
            ["s", "skip"],
            ["m", "I'll do it"],
            ["r", "re-check"],
            ["p", "preflight"],
          ]}
        />
      </Panel>
    </box>
  );
}
