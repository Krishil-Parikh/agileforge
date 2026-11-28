import type { AgentView } from "@agileforge/events";
import { TextAttributes } from "@opentui/core";
import { For } from "solid-js";
import type { ScreenId } from "../keys/keymap.ts";
import { agentColor } from "../theme/agent-colors.ts";
import type { Theme } from "../theme/tokens.ts";
import { trunc } from "../util/format.ts";

export const NAV_ITEMS: Array<[string, ScreenId, string]> = [
  ["1", "mission", "Mission"],
  ["2", "agents", "Agents"],
  ["3", "meetings", "Meetings"],
  ["4", "board", "Sprint"],
  ["5", "documents", "Docs"],
  ["6", "diffs", "Diffs"],
  ["7", "git", "Git"],
  ["8", "qa", "QA"],
  ["9", "memory", "Memory"],
  ["0", "graph", "Graph"],
  ["t", "timeline", "Timeline"],
  ["T", "roster", "Team"],
  ["a", "approvals", "Approvals"],
  ["e", "environment", "Env"],
  ["v", "advisor", "Advisor"],
  ["$", "costs", "Costs"],
  ["L", "logs", "Logs"],
];

export function statusGlyph(status: string): string {
  switch (status) {
    case "working":
      return "●";
    case "waiting_input":
      return "◐";
    case "paused":
      return "◐";
    case "error":
      return "✕";
    case "stopped":
      return "⊘";
    default:
      return "○";
  }
}

export function Nav(props: { theme: Theme; screen: ScreenId; agents: AgentView[]; compact: boolean }) {
  const t = () => props.theme;
  return (
    <box
      flexDirection="column"
      width={props.compact ? 6 : 22}
      flexShrink={0}
      borderColor={t().border}
      border={["right"]}
      paddingLeft={1}
    >
      <For each={NAV_ITEMS}>
        {([key, id, label]) => (
          <text bg={props.screen === id ? t().selection : undefined}>
            <span style={{ fg: t().accent }}>{key}</span>
            <span style={{ fg: props.screen === id ? t().fg : t().muted }}>{props.compact ? "" : ` ${label}`}</span>
          </text>
        )}
      </For>
      <text> </text>
      <text attributes={TextAttributes.BOLD} fg={t().muted}>
        {props.compact ? "AG" : "AGENTS"}
      </text>
      <For each={props.agents}>
        {(a) => (
          <text>
            <span style={{ fg: agentColor(a.role, a.lane) }}>{statusGlyph(a.status)}</span>
            <span style={{ fg: a.status === "error" ? t().danger : t().fg }}>
              {props.compact ? "" : ` ${trunc(a.id, 17)}`}
            </span>
          </text>
        )}
      </For>
    </box>
  );
}
