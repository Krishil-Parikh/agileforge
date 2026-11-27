import { TextAttributes } from "@opentui/core";
import { For, Show } from "solid-js";
import { Badge, type BadgeTone } from "../components/Panel.tsx";
import type { Theme } from "../theme/tokens.ts";
import { formatUsd } from "../util/format.ts";

const BADGE_TONE: Record<string, BadgeTone> = {
  RUNNING: "ok",
  PAUSED: "warn",
  RECOVERY: "danger",
  "SME REVIEW": "warn",
  KICKOFF: "special",
  DONE: "accent",
  SETUP: "info",
  OFFLINE: "danger",
};

export function Header(props: {
  theme: Theme;
  project?: string;
  screen: string;
  sprint?: string;
  badge?: string;
  agents?: number;
  spent?: number;
  budget?: number;
  approvals?: number;
  online: boolean;
  /** Narrow terminals (§11, 100–119 cols): the agent list moves here as coloured dots with a status glyph. */
  agentDots?: Array<{ id: string; color: string; status: string }>;
}) {
  const t = () => props.theme;
  return (
    <box flexDirection="row" height={1} flexShrink={0} backgroundColor={t().panel} paddingLeft={1} gap={2}>
      <text attributes={TextAttributes.BOLD} fg={t().accent}>
        ◆ AgileForge
      </text>
      <Show when={props.project}>
        <text fg={t().fg}>{props.project}</text>
      </Show>
      <text fg={t().muted}>{props.screen}</text>
      <Show when={props.sprint}>
        <text fg={t().muted}>{props.sprint}</text>
      </Show>
      <Show when={props.agentDots?.length}>
        <text>
          <For each={props.agentDots ?? []}>
            {(a) => <span style={{ fg: a.color }}>{`${agentDot(a.status)} `}</span>}
          </For>
        </text>
      </Show>
      <Show
        when={!props.online}
        fallback={
          <Show when={props.badge}>
            {(b: () => string) => <Badge theme={t()} text={b()} tone={BADGE_TONE[b()] ?? "info"} />}
          </Show>
        }
      >
        <Badge theme={t()} text="OFFLINE" tone="danger" />
      </Show>
      <Show when={props.agents !== undefined}>
        <text fg={t().muted}>{`${props.agents} agents`}</text>
      </Show>
      <Show when={props.budget !== undefined}>
        <text fg={t().warn}>{`${formatUsd(props.spent ?? 0)}/${formatUsd(props.budget ?? 0)}`}</text>
      </Show>
      <Show when={props.approvals !== undefined}>
        <text fg={(props.approvals ?? 0) > 0 ? t().danger : t().muted}>{`⚑ ${props.approvals}`}</text>
      </Show>
    </box>
  );
}

/** Glyph per agent status — colour is never the only signal (§12). */
export const agentDot = (status: string): string =>
  status === "working"
    ? "●"
    : status === "error"
      ? "✗"
      : status === "paused"
        ? "‖"
        : status === "waiting_input"
          ? "?"
          : "○";
