import type { AnyEvent } from "@agileforge/events";
import { For } from "solid-js";
import { describe, eventActor } from "../store/selectors.ts";
import { colorForAgentId } from "../theme/agent-colors.ts";
import type { Theme } from "../theme/tokens.ts";
import { clock, pad, trunc } from "../util/format.ts";

export function EventStream(props: { theme: Theme; events: AnyEvent[]; rows: number; width: number; filter?: string }) {
  const t = () => props.theme;
  const shown = () => {
    const f = props.filter;
    const evs = f ? props.events.filter((e) => (e.agentId ?? "").includes(f) || e.type.startsWith(f)) : props.events;
    return evs
      .filter((e) => e.type !== "llm.stream_delta" && e.type !== "agent.text_delta" && e.type !== "tool.output")
      .slice(-props.rows);
  };
  return (
    <box
      flexDirection="column"
      height={props.rows + 1}
      flexShrink={0}
      border={["top"]}
      borderColor={t().border}
      title=" live events "
      titleColor={t().muted}
    >
      <For each={shown()}>
        {(ev) => (
          <text>
            <span style={{ fg: t().muted }}>{`${clock(ev.ts)} `}</span>
            <span style={{ fg: colorForAgentId(eventActor(ev)) }}>{pad(eventActor(ev), 16)}</span>
            <span style={{ fg: t().fg }}>{` ${trunc(describe(ev), Math.max(10, props.width - 30))}`}</span>
          </text>
        )}
      </For>
    </box>
  );
}
