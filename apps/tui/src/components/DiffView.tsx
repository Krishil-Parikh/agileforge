// Unified diff renderer (design §6.10). Takes a unified diff string, nothing else (design §10 rule).
import { For } from "solid-js";
import type { Theme } from "../theme/tokens.ts";
import { trunc } from "../util/format.ts";

export interface DiffLine {
  kind: "add" | "del" | "hunk" | "file" | "ctx";
  text: string;
  oldNo?: number;
  newNo?: number;
}

export function parseUnified(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("Index:") || raw.startsWith("====")) continue;
    if (raw.startsWith("--- ") || raw.startsWith("+++ ")) out.push({ kind: "file", text: raw });
    else if (raw.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw);
      oldNo = Number(m?.[1] ?? 0);
      newNo = Number(m?.[2] ?? 0);
      out.push({ kind: "hunk", text: raw });
    } else if (raw.startsWith("+")) out.push({ kind: "add", text: raw.slice(1), newNo: newNo++ });
    else if (raw.startsWith("-")) out.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++ });
    else if (raw.startsWith(" ")) out.push({ kind: "ctx", text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
  }
  return out;
}

export function hunkStarts(lines: DiffLine[]): number[] {
  return lines.flatMap((l, i) => (l.kind === "hunk" ? [i] : []));
}

export function DiffView(props: { theme: Theme; diff: string; width: number; maxLines?: number; offset?: number }) {
  const t = () => props.theme;
  const lines = () => {
    const all = parseUnified(props.diff);
    const off = props.offset ?? 0;
    return all.slice(off, off + (props.maxLines ?? all.length));
  };
  const color = (l: DiffLine) =>
    l.kind === "add"
      ? t().ok
      : l.kind === "del"
        ? t().danger
        : l.kind === "hunk"
          ? t().special
          : l.kind === "file"
            ? t().muted
            : t().fg;
  const sign = (l: DiffLine) => (l.kind === "add" ? "+" : l.kind === "del" ? "−" : l.kind === "ctx" ? " " : "");
  const no = (n?: number) => (n === undefined ? "    " : String(n).padStart(4));
  return (
    <box flexDirection="column">
      <For each={lines()}>
        {(l) => (
          <text>
            <span style={{ fg: t().muted }}>
              {l.kind === "hunk" || l.kind === "file" ? "         " : `${no(l.oldNo)} ${no(l.newNo)}`}
            </span>
            <span style={{ fg: color(l) }}>{` ${sign(l)}${trunc(l.text, Math.max(10, props.width - 14))}`}</span>
          </text>
        )}
      </For>
    </box>
  );
}
