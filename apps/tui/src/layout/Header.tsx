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
  integrated?: { label: string; tone: "ok" | "danger" | "muted" };
  /** Below 140 columns (§11): drop the screen title and agent count so nothing wraps. */
  compact?: boolean;
}) {
  const t = () => props.theme;
  return (
    <box
      flexDirection="row"
      height={1}
      flexShrink={0}
      backgroundColor={t().panel}
      paddingLeft={1}
      gap={props.compact ? 1 : 2}
    >
      <text flexShrink={0} attributes={TextAttributes.BOLD} fg={t().accent}>
        ◆ AgileForge
      </text>
      <Show when={props.project}>
        <text flexShrink={0} fg={t().fg}>
          {props.project}
        </text>
      </Show>
      <Show when={!props.compact}>
        <text flexShrink={0} fg={t().muted}>
          {props.screen}
        </text>
      </Show>
      <Show when={props.sprint}>
        <text flexShrink={0} fg={t().muted}>
          {props.sprint}
        </text>
      </Show>
      <Show when={props.integrated}>
        {(h: () => { label: string; tone: "ok" | "danger" | "muted" }) => (
          <text flexShrink={0} fg={h().tone === "ok" ? t().ok : h().tone === "danger" ? t().danger : t().muted}>
            {h().label}
          </text>
        )}
      </Show>
      <Show when={props.agentDots?.length}>
        <text flexShrink={0}>
          <For each={props.agentDots ?? []}>
            {(a) => <span style={{ fg: a.color }}>{`${agentDot(a.status)} `}</span>}
          </For>
        </text>
      </Show>
      <Show
        when={!props.online}
        fallback={
          <Show when={props.badge}>
            {(b: () => string) => (
              <box flexShrink={0}>
                <Badge theme={t()} text={b()} tone={BADGE_TONE[b()] ?? "info"} />
              </box>
            )}
          </Show>
        }
      >
        <box flexShrink={0}>
          <Badge theme={t()} text="OFFLINE" tone="danger" />
        </box>
      </Show>
      <Show when={props.agents !== undefined && !props.compact}>
        <text flexShrink={0} fg={t().muted}>{`${props.agents} agents`}</text>
      </Show>
      <Show when={props.budget !== undefined}>
        <text flexShrink={0} fg={t().warn}>{`${formatUsd(props.spent ?? 0)}/${formatUsd(props.budget ?? 0)}`}</text>
      </Show>
      <Show when={props.approvals !== undefined}>
        <text flexShrink={0} fg={(props.approvals ?? 0) > 0 ? t().danger : t().muted}>{`⚑ ${props.approvals}`}</text>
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
