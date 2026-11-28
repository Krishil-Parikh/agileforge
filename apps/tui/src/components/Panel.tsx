// Reusable widgets. No AgileForge concepts beyond props (design §10 rules).
import { TextAttributes } from "@opentui/core";
import { For, type JSX, Show } from "solid-js";
import { borderProps } from "../theme/display.ts";
import type { Theme } from "../theme/tokens.ts";
import { bar, pad } from "../util/format.ts";
import { emptyCopy } from "../util/screen-state.ts";

export function Panel(props: {
  theme: Theme;
  title: string;
  children?: JSX.Element;
  focused?: boolean;
  width?: number | `${number}%`;
  height?: number | `${number}%`;
  flexGrow?: number;
  /** Flex basis: 0 makes siblings with the same flexGrow share the width evenly, whatever their content. */
  basis?: number;
  bottomTitle?: string;
}) {
  return (
    <box
      border
      {...borderProps()}
      borderColor={props.focused ? props.theme.accent : props.theme.border}
      title={` ${props.title} `}
      titleColor={props.focused ? props.theme.accent : props.theme.fg}
      {...(props.bottomTitle ? { bottomTitle: ` ${props.bottomTitle} ` } : {})}
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
      {...(props.width !== undefined ? { width: props.width } : {})}
      {...(props.height !== undefined ? { height: props.height } : {})}
      flexGrow={props.flexGrow ?? 0}
      {...(props.basis !== undefined ? { flexBasis: props.basis } : {})}
      flexShrink={1}
      minWidth={0}
      minHeight={0}
    >
      {props.children}
    </box>
  );
}

export type BadgeTone = "ok" | "warn" | "danger" | "info" | "special" | "accent" | "muted";

export function Badge(props: { theme: Theme; text: string; tone: BadgeTone }) {
  return (
    <text>
      <span style={{ fg: props.theme.bg, bg: props.theme[props.tone] }}>{` ${props.text} `}</span>
    </text>
  );
}

export function ProgressBar(props: { theme: Theme; frac: number; width: number; tone?: BadgeTone; label?: string }) {
  return (
    <text>
      <span style={{ fg: props.theme[props.tone ?? "accent"] }}>{bar(props.frac, props.width)}</span>
      <Show when={props.label}>
        <span style={{ fg: props.theme.muted }}>{` ${props.label}`}</span>
      </Show>
    </text>
  );
}

export interface Column<R> {
  title: string;
  width: number;
  get: (row: R) => string;
  color?: (row: R) => string | undefined;
}

export function Table<R>(props: {
  theme: Theme;
  columns: Column<R>[];
  rows: R[];
  selected?: number;
  empty?: string;
  maxRows?: number;
}) {
  const visible = () => {
    const max = props.maxRows ?? props.rows.length;
    const sel = props.selected ?? 0;
    const start = Math.max(0, Math.min(sel - Math.floor(max / 2), props.rows.length - max));
    return props.rows.slice(start, start + max).map((r, i) => ({ r, i: start + i }));
  };
  return (
    <box flexDirection="column">
      <text attributes={TextAttributes.BOLD} fg={props.theme.muted}>
        {props.columns.map((c) => pad(c.title, c.width)).join(" ")}
      </text>
      <Show
        when={props.rows.length > 0}
        fallback={<text fg={props.theme.muted}>{props.empty ?? "Nothing here yet."}</text>}
      >
        <For each={visible()}>
          {({ r, i }) => (
            <text bg={i === props.selected ? props.theme.selection : undefined}>
              <For each={props.columns}>
                {(c) => <span style={{ fg: c.color?.(r) ?? props.theme.fg }}>{`${pad(c.get(r), c.width)} `}</span>}
              </For>
            </text>
          )}
        </For>
      </Show>
    </box>
  );
}

export function KeyHints(props: { theme: Theme; hints: Array<[string, string]> }) {
  return (
    <text>
      <For each={props.hints}>
        {([k, label]) => (
          <>
            <span style={{ fg: props.theme.accent }}>{k}</span>
            <span style={{ fg: props.theme.muted }}>{` ${label}   `}</span>
          </>
        )}
      </For>
    </text>
  );
}

/** §7.5 empty state: why it is empty, and the key that fixes it (from EMPTY_COPY when `screen` is given). */
export function EmptyState(props: { theme: Theme; message: string; hint?: string; screen?: string }) {
  const hint = () => props.hint ?? (props.screen ? emptyCopy(props.screen).hint : undefined);
  return (
    <box flexDirection="column" paddingTop={1}>
      <text fg={props.theme.muted}>{props.message}</text>
      <Show when={hint()}>
        <text fg={props.theme.accent}>{hint()}</text>
      </Show>
    </box>
  );
}
