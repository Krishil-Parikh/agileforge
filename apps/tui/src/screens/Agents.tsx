// Screen 02 Agents (list) and 09 Agent detail (design §6.9): watch one agent think and work in real time.
import type { AgentView } from "@agileforge/events";
import { TextAttributes } from "@opentui/core";
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, onCleanup, Show } from "solid-js";
import type { App } from "../app.ts";
import { DiffView } from "../components/DiffView.tsx";
import { Badge, EmptyState, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { type StreamRow, StreamView } from "../components/StreamView.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { agentColor } from "../theme/agent-colors.ts";
import { glyph } from "../theme/display.ts";
import { contractLines, elapsed, inFlightTools, killDecision, leaseLines, modeHistory } from "../util/agent-work.ts";
import { formatTokens, formatUsd } from "../util/format.ts";

export function Agents(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [sel, setSel] = createSignal(0);
  const agents = () => app.state().snapshot?.agents ?? [];
  registerScreenKeys("agents", (k) => {
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(agents().length - 1, s + 1));
    else if (k === "return" || k === "enter") {
      const a = agents()[sel()];
      if (a) {
        app.setSelectedAgent(a.id);
        app.navigate("agent_detail");
      }
    } else return false;
    return true;
  });
  return (
    <Panel theme={t()} title="Team" flexGrow={1}>
      <Table<AgentView>
        theme={t()}
        selected={sel()}
        rows={agents()}
        empty="No agents yet — the team is formed after ingestion (or run `agileforge task run`)."
        columns={[
          { title: "agent", width: 14, get: (a) => a.id, color: (a) => agentColor(a.role, a.lane) },
          { title: "role", width: 12, get: (a) => a.role },
          {
            title: "mode",
            width: 12,
            get: (a) => a.mode,
            color: (a) => (a.mode === "debugging" ? t().danger : a.mode === "meeting" ? t().special : t().fg),
          },
          { title: "status", width: 13, get: (a) => a.status },
          { title: "doing", width: 40, get: (a) => a.doing ?? "—" },
          { title: "tokens", width: 8, get: (a) => formatTokens(a.tokensIn + a.tokensOut) },
          { title: "cost", width: 7, get: (a) => formatUsd(a.costUsd) },
        ]}
      />
    </Panel>
  );
}

export function AgentDetail(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const id = () => app.selectedAgent() ?? app.state().snapshot?.agents[0]?.id ?? null;
  const agent = () => app.state().snapshot?.agents.find((a) => a.id === id());
  // P12-07: live shell timers, collapse of finished tools, private memory inspector, guarded kill/restart.
  const [now, setNow] = createSignal(Date.now());
  const tick = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(tick));
  const [collapsed, setCollapsed] = createSignal(false);
  const [memOpen, setMemOpen] = createSignal(false);
  const [notes, setNotes] = createSignal<Array<{ path: string; text: string }>>([]);
  let lastK: number | null = null;
  const modes = () => modeHistory(app.state().events, id() ?? "");
  const running = () => inFlightTools(app.state().tools.values(), id() ?? "");
  const rows = (): StreamRow[] => {
    const s = app.state();
    const out: Array<StreamRow & { at: number }> = [];
    const text = s.streams.get(id() ?? "");
    // P12-06: what you (or the supervisor / other agents) sent this agent, in time order with its tool calls.
    for (const e of s.events) {
      if (e.type !== "agent.message" || e.agentId !== id()) continue;
      const p = e.payload as { from?: string; body?: string; kind?: string };
      out.push({
        at: e.ts,
        kind: "message",
        from: p.from ?? "you",
        text: p.body ?? "",
        followUp: p.kind === "follow_up",
      });
    }
    for (const tr of s.tools.values()) {
      if (tr.agentId !== id()) continue;
      const live = tr.ok === undefined && !tr.denied;
      if (collapsed() && !live) continue;
      out.push({
        at: tr.startedAt,
        kind: "tool",
        tool: tr.tool,
        args: tr.argsSummary,
        ok: tr.ok ?? false,
        running: tr.ok === undefined && !tr.denied,
        ...(tr.denied ? { denied: tr.denied } : {}),
        ...(tr.durationMs !== undefined
          ? { durationMs: tr.durationMs }
          : live
            ? { durationMs: now() - tr.startedAt, summary: `running ${elapsed(now() - tr.startedAt)}` }
            : {}),
        ...(tr.summary ? { summary: tr.summary } : {}),
      });
    }
    out.sort((a, b) => a.at - b.at);
    const rowsOut: StreamRow[] = out.map(({ at: _at, ...r }) => r);
    if (text) rowsOut.push({ kind: "text", text: text.slice(-600) });
    return rowsOut;
  };
  const lastDiff = () => [...app.state().diffs].reverse().find((d) => d.agentId === id());
  registerScreenKeys("agent_detail", (k) => {
    if (k === "o") setCollapsed((v) => !v);
    else if (k === "m") {
      const open = !memOpen();
      setMemOpen(open);
      if (open)
        void app.api
          .get<{ notes: Array<{ path: string; text: string }> }>(`/projects/${app.projectId()}/memory/private/${id()}`)
          .then((r) => setNotes(r.notes))
          .catch(() => setNotes([]));
    } else if (k === "k") {
      const decision = killDecision({ inFlight: running().length, lastPressAt: lastK, now: Date.now() });
      if (decision === "confirm") {
        lastK = Date.now();
        app.notify(
          `${id()} has ${running()
            .map((r) => r.tool)
            .join(", ")} in flight — press k again to restart`,
          "warn",
        );
      } else {
        lastK = null;
        void app.api
          .post(`/projects/${app.projectId()}/agents/${id()}/restart`)
          .then(() => app.notify(`restarting ${id()} from its last cursor`, "info"))
          .catch((e) => app.notify(String(e), "warn"));
      }
    } else if (k === "d") app.navigate("diffs");
    else if (k === "p")
      void app.api
        .post(`/projects/${app.projectId()}/agents/${id()}/pause`)
        .catch((e) => app.notify(String(e), "warn"));
    else return false;
    return true;
  });
  return (
    <box flexDirection="column" flexGrow={1} gap={0}>
      <Show when={agent()} fallback={<EmptyState theme={t()} message="No agent selected." hint="2 Agents" />}>
        {(a: () => AgentView) => (
          <>
            <box flexDirection="row" gap={2} height={1}>
              <text attributes={TextAttributes.BOLD} fg={agentColor(a().role, a().lane)}>
                {a().id}
              </text>
              <text fg={t().muted}>{`${a().role}${a().lane ? ` · ${a().lane}` : ""}`}</text>
              <Badge theme={t()} text={a().mode.toUpperCase()} tone={a().mode === "debugging" ? "danger" : "accent"} />
              <text fg={t().muted}>{`task ${a().taskId ?? "—"} · ${a().worktreePath ?? ""}`}</text>
            </box>
            <Show when={modes().length}>
              <box flexDirection="row" gap={1} height={1}>
                <text fg={t().muted}>modes</text>
                <For each={modes().slice(-6)}>
                  {(m) => <Badge theme={t()} text={m.mode} tone={m.mode === "debugging" ? "danger" : "muted"} />}
                </For>
              </box>
            </Show>
            <Panel theme={t()} title="Stream" flexGrow={1}>
              <StreamView
                theme={t()}
                rows={rows()}
                width={dims().width - 70}
                maxRows={Math.max(5, dims().height - 30)}
              />
            </Panel>
            <Show when={memOpen()}>
              <Panel theme={t()} title={`Private memory · ${notes().length} note(s)`} height={14}>
                <Show when={notes().length} fallback={<text fg={t().muted}>No private notes.</text>}>
                  <For each={notes().slice(0, 6)}>
                    {(n) => (
                      <text
                        fg={t().fg}
                        wrapMode="word"
                      >{`${n.path}: ${n.text.replace(/\s+/g, " ").slice(0, 160)}`}</text>
                    )}
                  </For>
                </Show>
              </Panel>
            </Show>
            <Panel
              theme={t()}
              title={
                lastDiff()
                  ? `Live diff · ${lastDiff()!.path} +${lastDiff()!.added} −${lastDiff()!.removed}`
                  : "Live diff"
              }
              height={14}
            >
              <Show when={lastDiff()} fallback={<text fg={t().muted}>No edits yet.</text>}>
                <DiffView theme={t()} diff={lastDiff()!.diff} width={dims().width - 70} maxLines={11} />
              </Show>
            </Panel>
            <KeyHints
              theme={t()}
              hints={[
                [":", "message"],
                ["p", "pause"],
                ["v", "advisor"],
                ["d", "full diff"],
                ["o", collapsed() ? "expand tools" : "collapse tools"],
                ["m", "private memory"],
                ["k", "restart worker"],
              ]}
            />
          </>
        )}
      </Show>
    </box>
  );
}

export function AgentInspector(props: { app: App }) {
  const t = () => props.app.theme();
  const a = () => props.app.state().snapshot?.agents.find((x) => x.id === (props.app.selectedAgent() ?? ""));
  return (
    <box flexDirection="column">
      <text attributes={TextAttributes.BOLD} fg={t().fg}>
        Session
      </text>
      <Show when={a()} fallback={<text fg={t().muted}>—</text>}>
        {(x: () => AgentView) => (
          <>
            <Show when={x().status === "error"}>
              <text fg={t().danger} attributes={TextAttributes.BOLD}>
                {`${glyph("fail")} crashed — Enter, then k to restart from its cursor`}
              </text>
            </Show>
            <text
              fg={t().muted}
            >{`tokens in ${formatTokens(x().tokensIn)} · cached ${formatTokens(x().tokensCached)}`}</text>
            <text fg={t().muted}>{`tokens out ${formatTokens(x().tokensOut)}`}</text>
            <text fg={t().warn}>{`cost ${formatUsd(x().costUsd)}`}</text>
            <text fg={t().muted}>{`profile ${x().modelProfile}`}</text>
            <text attributes={TextAttributes.BOLD} fg={t().fg}>
              Leases
            </text>
            <Show
              when={leaseLines(x().id, props.app.state().snapshot?.leases ?? []).length}
              fallback={<text fg={t().muted}>none</text>}
            >
              <For each={leaseLines(x().id, props.app.state().snapshot?.leases ?? [])}>
                {(l) => <text fg={t().fg}>{l}</text>}
              </For>
            </Show>
            <text attributes={TextAttributes.BOLD} fg={t().fg}>
              Contracts
            </text>
            <Show
              when={contractLines(x().id, props.app.state().snapshot?.contracts ?? []).length}
              fallback={<text fg={t().muted}>none</text>}
            >
              <For each={contractLines(x().id, props.app.state().snapshot?.contracts ?? [])}>
                {(l) => <text fg={l.includes(" broken ") ? t().danger : t().fg}>{l}</text>}
              </For>
            </Show>
          </>
        )}
      </Show>
    </box>
  );
}
