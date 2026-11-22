// GraphView (design §6.16): a layered text layout around one focus node — callers/importers on the left,
// callees/contained on the right — capped at ~20 nodes so it stays readable in a terminal.
import { For } from "solid-js";
import type { Theme } from "../theme/tokens.ts";

export interface GNode {
  id: string;
  label: string;
  kind: string;
  file?: string;
}
export interface GNeighbour {
  node: GNode;
  via: string;
  dir: "out" | "in";
  depth: number;
}

export const NODE_CAP = 20;

/** Split neighbours into left (incoming) and right (outgoing) columns, depth-1 first, capped in total. */
export function layered(
  neighbours: GNeighbour[],
  cap = NODE_CAP,
): { left: GNeighbour[]; right: GNeighbour[]; hidden: number } {
  const sorted = [...neighbours].sort(
    (a, b) => a.depth - b.depth || a.via.localeCompare(b.via) || a.node.label.localeCompare(b.node.label),
  );
  const shown = sorted.slice(0, cap - 1);
  return {
    left: shown.filter((n) => n.dir === "in"),
    right: shown.filter((n) => n.dir === "out"),
    hidden: Math.max(0, sorted.length - shown.length),
  };
}

const icon = (k: string) =>
  k === "file" ? "▤" : k === "class" ? "◆" : k === "interface" || k === "type" ? "◇" : k === "method" ? "·" : "ƒ";

export function GraphView(props: {
  theme: Theme;
  focus: GNode;
  neighbours: GNeighbour[];
  selected: number;
  width: number;
}) {
  const t = () => props.theme;
  const lay = () => layered(props.neighbours);
  const col = () => Math.max(18, Math.floor((props.width - 24) / 2));
  const ordered = () => [...lay().left, ...lay().right];
  const cell = (n: GNeighbour) =>
    `${n.dir === "in" ? "" : `${n.via} → `}${icon(n.node.kind)} ${n.node.label}${n.dir === "in" ? ` → ${n.via}` : ""}`;
  return (
    <box flexDirection="row" gap={1} flexGrow={1}>
      <box flexDirection="column" width={col()}>
        <text fg={t().muted}>{"callers / importers"}</text>
        <For each={lay().left}>
          {(n) => (
            <text
              bg={ordered().indexOf(n) === props.selected ? t().selection : undefined}
              fg={n.depth > 1 ? t().muted : t().fg}
            >
              {cell(n).slice(-col())}
            </text>
          )}
        </For>
      </box>
      <box flexDirection="column" width={22} alignItems="center">
        <text fg={t().accent}>{`${icon(props.focus.kind)} ${props.focus.label}`.slice(0, 22)}</text>
        <text fg={t().muted}>{(props.focus.file ?? "").slice(-22)}</text>
        <text fg={t().muted}>{lay().hidden ? `+${lay().hidden} hidden` : ""}</text>
      </box>
      <box flexDirection="column" width={col()}>
        <text fg={t().muted}>{"calls / contains"}</text>
        <For each={lay().right}>
          {(n) => (
            <text
              bg={ordered().indexOf(n) === props.selected ? t().selection : undefined}
              fg={n.depth > 1 ? t().muted : t().fg}
            >
              {cell(n).slice(0, col())}
            </text>
          )}
        </For>
      </box>
    </box>
  );
}
