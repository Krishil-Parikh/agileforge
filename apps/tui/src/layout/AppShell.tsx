// Global layout skeleton (design §3): header · nav | main | inspector · live events · command bar.
// Responsive rules from design §11.
import { useTerminalDimensions } from "@opentui/solid";
import { For, type JSX, Show } from "solid-js";
import type { App } from "../app.ts";
import { integratedHealth } from "../store/selectors.ts";
import { agentColor } from "../theme/agent-colors.ts";
import { shellState, skeletonRows } from "../util/screen-state.ts";
import { CommandBar, type InputMode } from "./CommandBar.tsx";
import { EventStream } from "./EventStream.tsx";
import { Header } from "./Header.tsx";
import { Nav } from "./Nav.tsx";

export function layoutFor(width: number, height: number) {
  return {
    tooSmall: width < 100,
    navCompact: width < 120,
    inspector: width >= 160 ? 44 : width >= 140 ? 36 : 0,
    eventRows: height >= 40 ? 5 : height >= 32 ? 2 : 0,
  };
}

export function AppShell(props: {
  app: App;
  screenTitle: string;
  main: JSX.Element;
  inspector?: JSX.Element;
  inspectorOverlay: boolean;
  mode: InputMode;
  hints: Array<[string, string]>;
  onSubmit: (line: string) => void;
  onCancel: () => void;
}) {
  const app = props.app;
  const dims = useTerminalDimensions();
  const L = () => layoutFor(dims().width, dims().height);
  const snap = () => app.state().snapshot;
  const t = () => app.theme();
  const shell = () =>
    shellState({ projectId: app.projectId(), hasSnapshot: !!app.state().snapshot, online: app.online() });
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={t().bg}>
      <Show
        when={!L().tooSmall}
        fallback={
          <box flexDirection="column" padding={1}>
            <text fg={t().warn}>Terminal too small (need at least 100 columns; 120 × 36 recommended).</text>
            <text fg={t().fg}>{`${snap()?.project.badge ?? ""}  ⚑ ${snap()?.project.pendingApprovals ?? 0}`}</text>
          </box>
        }
      >
        <Header
          theme={t()}
          screen={props.screenTitle}
          compact={dims().width < 140}
          online={app.online()}
          {...(snap()
            ? {
                project: snap()!.project.name,
                badge: snap()!.project.badge,
                agents: snap()!.agents.length,
                spent: snap()!.project.spentUsd,
                budget: snap()!.project.budgetUsd,
                approvals: snap()!.project.pendingApprovals,
                integrated: integratedHealth(app.state().events, snap()!.project.integratedSha),
                ...(L().navCompact
                  ? {
                      agentDots: snap()!.agents.map((a) => ({
                        id: a.id,
                        color: agentColor(a.role, a.lane),
                        status: a.status,
                      })),
                    }
                  : {}),
                ...(snap()!.project.sprint ? { sprint: `sprint ${snap()!.project.sprint!.number}` } : {}),
              }
            : {})}
        />
        <box flexDirection="row" flexGrow={1} minHeight={0}>
          <Show when={app.projectId()}>
            <Nav theme={t()} screen={app.screen()} agents={snap()?.agents ?? []} compact={L().navCompact} />
          </Show>
          <box flexDirection="column" flexGrow={1} minWidth={0} paddingLeft={1} paddingRight={1}>
            <Show when={shell() === "offline"}>
              <text fg={t().warn}>{`OFFLINE — reconnecting… (showing state as of seq ${app.state().lastSeq})`}</text>
            </Show>
            <Show
              when={shell() !== "loading"}
              fallback={
                <box flexDirection="column" paddingTop={1}>
                  <text fg={t().muted}>{"loading project…"}</text>
                  <For each={skeletonRows(8, dims().width - 70)}>{(r) => <text fg={t().border}>{r}</text>}</For>
                </box>
              }
            >
              {props.main}
            </Show>
          </box>
          <Show when={props.inspector && (L().inspector > 0 || props.inspectorOverlay)}>
            <box
              width={L().inspector || 40}
              flexShrink={0}
              flexDirection="column"
              border={["left"]}
              borderColor={t().border}
              paddingLeft={1}
            >
              {props.inspector}
            </box>
          </Show>
        </box>
        <Show when={app.projectId() && (L().eventRows > 0 || app.eventsExpanded())}>
          <EventStream
            theme={t()}
            events={app.state().events}
            rows={app.eventsExpanded() ? 15 : L().eventRows || 5}
            width={dims().width}
          />
        </Show>
        <CommandBar
          theme={t()}
          mode={props.mode}
          toast={app.toast()}
          hints={props.hints}
          onSubmit={props.onSubmit}
          onCancel={props.onCancel}
        />
      </Show>
    </box>
  );
}
