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

// ---- side-by-side + grouping (DESIGN §6.10; plan P12-08) ----

export interface SplitRow {
  left?: DiffLine;
  right?: DiffLine;
  /** hunk/file header spanning both columns */
  header?: DiffLine;
}

/** Pair deletions with the additions that replace them; context appears on both sides. */
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const out: SplitRow[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++)
      out.push({ ...(dels[i] ? { left: dels[i] } : {}), ...(adds[i] ? { right: adds[i] } : {}) });
    dels = [];
    adds = [];
  };
  for (const l of lines) {
    if (l.kind === "del") dels.push(l);
    else if (l.kind === "add") adds.push(l);
    else {
      flush();
      if (l.kind === "ctx") out.push({ left: l, right: l });
      else out.push({ header: l });
    }
  }
  flush();
  return out;
}

/** Group change entries by agent or task (header rows + entries), newest group first. */
export function groupEntries<E extends { agentId: string | null; taskId: string | null; ts: number }>(
  entries: E[],
  by: "agent" | "task" | null,
): Array<{ group: string; entries: E[] }> {
  if (!by) return [{ group: "", entries }];
  const m = new Map<string, E[]>();
  for (const e of entries) {
    const k = (by === "agent" ? e.agentId : e.taskId) ?? "(none)";
    m.set(k, [...(m.get(k) ?? []), e]);
  }
  return [...m.entries()]
    .map(([group, es]) => ({ group, entries: es }))
    .sort((a, b) => Math.max(...b.entries.map((e) => e.ts)) - Math.max(...a.entries.map((e) => e.ts)));
}

export function SplitDiffView(props: {
  theme: Theme;
  diff: string;
  width: number;
  maxLines?: number;
  offset?: number;
}) {
  const t = () => props.theme;
  const col = () => Math.max(12, Math.floor((props.width - 3) / 2));
  const rows = () => {
    const all = splitRows(parseUnified(props.diff));
    const off = props.offset ?? 0;
    return all.slice(off, off + (props.maxLines ?? all.length));
  };
  const cell = (l: DiffLine | undefined, w: number) =>
    l
      ? `${String((l.kind === "add" ? l.newNo : l.oldNo) ?? "").padStart(4)} ${trunc(l.text, w - 6)}`.padEnd(w)
      : "".padEnd(w);
  return (
    <box flexDirection="column">
      <For each={rows()}>
        {(r) =>
          r.header ? (
            <text fg={r.header.kind === "hunk" ? t().special : t().muted}>{trunc(r.header.text, props.width)}</text>
          ) : (
            <text>
              <span style={{ fg: r.left?.kind === "del" ? t().danger : t().fg }}>{cell(r.left, col())}</span>
              <span style={{ fg: t().muted }}>{" │ "}</span>
              <span style={{ fg: r.right?.kind === "add" ? t().ok : t().fg }}>{cell(r.right, col())}</span>
            </text>
          )
        }
      </For>
    </box>
  );
}
