// Screen 10 Diff viewer (DESIGN §6.10; plans P4, P12-08): every code change across agents. Uncommitted changes are
// live from tool results' details.unifiedDiff; committed / merged / reverted come from git via the daemon — never
// reconstructed from model text. Keys: u/c/m/r state, a/t group by agent/task, ↑↓ file, j/k (n/N) hunk, s split,
// f full file, b blame (agent + task per line).
import { useTerminalDimensions } from "@opentui/solid";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import type { App } from "../app.ts";
import { DiffView, groupEntries, hunkStarts, parseUnified, SplitDiffView } from "../components/DiffView.tsx";
import { Badge, EmptyState, Panel } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { colorForAgentId } from "../theme/agent-colors.ts";
import { clock, trunc } from "../util/format.ts";

export type DiffState = "uncommitted" | "committed" | "merged" | "reverted";

export interface ChangeEntry {
  key: string;
  state: DiffState;
  path: string;
  agentId: string | null;
  taskId: string | null;
  added: number;
  removed: number;
  ts: number;
  /** Live diff text (uncommitted) or the commit to fetch it from. */
  diff?: string;
  sha?: string;
}

interface BlameLine {
  line: number;
  text: string;
  agentId: string | null;
  taskId: string | null;
}

const STATES: DiffState[] = ["uncommitted", "committed", "merged", "reverted"];

export function Diffs(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [state, setState] = createSignal<DiffState>("uncommitted");
  const [groupBy, setGroupBy] = createSignal<"agent" | "task" | null>(null);
  const [sel, setSel] = createSignal(0);
  const [offset, setOffset] = createSignal(0);
  const [split, setSplit] = createSignal(false);
  const [view, setView] = createSignal<"diff" | "file" | "blame">("diff");
  const [remote, setRemote] = createSignal<ChangeEntry[]>([]);
  const [text, setText] = createSignal<string>("");
  const [blameLines, setBlame] = createSignal<BlameLine[]>([]);
  const pid = () => app.projectId();

  const live = (): ChangeEntry[] =>
    [...app.state().diffs].reverse().map((d) => ({
      key: `live-${d.seq}`,
      state: "uncommitted" as const,
      path: d.path,
      agentId: d.agentId,
      taskId: d.taskId,
      added: d.added,
      removed: d.removed,
      ts: d.ts,
      diff: d.diff,
    }));
  const entries = () => (state() === "uncommitted" ? live() : remote());
  const groups = () => groupEntries(entries(), groupBy());
  const ordered = () => groups().flatMap((g) => g.entries);
  const current = () => ordered()[sel()];

  const loadState = (s: DiffState) => {
    setState(s);
    setSel(0);
    setOffset(0);
    if (s === "uncommitted" || !pid()) return;
    void app.api
      .get<{ entries: Array<Omit<ChangeEntry, "key">> }>(`/projects/${pid()}/diffs?state=${s}`)
      .then((r) => setRemote(r.entries.map((e, i) => ({ ...e, key: `${s}-${e.sha}-${e.path}-${i}` }))))
      .catch(() => setRemote([]));
  };

  // `y` copies the selected file path (and SHA when committed).
  createEffect(() => {
    const c = current();
    app.setCopyTarget(c ? (c.sha ? `${c.sha} ${c.path}` : c.path) : null);
  });
  onCleanup(() => app.setCopyTarget(null));

  // The selected change's text: live diff, a commit's diff, the full file, or blame.
  createEffect(() => {
    const c = current();
    const v = view();
    setText("");
    setBlame([]);
    const id = pid();
    if (!c || !id) return;
    const ref = c.state === "uncommitted" ? "integrated" : (c.sha ?? "integrated");
    const path = encodeURIComponent(c.path);
    if (v === "diff") {
      if (c.diff !== undefined) setText(c.diff);
      else if (c.sha)
        void app.api
          .get<{ diff: string }>(`/projects/${id}/diff?sha=${c.sha}&path=${path}`)
          .then((r) => setText(r.diff))
          .catch(() => setText(""));
    } else if (v === "file")
      void app.api
        .get<{ text: string }>(`/projects/${id}/file?ref=${ref}&path=${path}`)
        .then((r) => setText(r.text))
        .catch(() => setText("(file not at that ref yet)"));
    else
      void app.api
        .get<{ lines: BlameLine[] }>(`/projects/${id}/blame?ref=${ref}&path=${path}`)
        .then((r) => setBlame(r.lines))
        .catch(() => setBlame([]));
  });

  registerScreenKeys("diffs", (k) => {
    const hs = () => hunkStarts(parseUnified(text()));
    if (k === "up") {
      setSel((s) => Math.max(0, s - 1));
      setOffset(0);
    } else if (k === "down") {
      setSel((s) => Math.min(Math.max(0, ordered().length - 1), s + 1));
      setOffset(0);
    } else if (k === "j" || k === "n" || k === "]") setOffset((o) => hs().find((h) => h > o) ?? o);
    else if (k === "k" || k === "N" || k === "[") setOffset((o) => [...hs()].reverse().find((h) => h < o) ?? 0);
    else if (k === "u") loadState("uncommitted");
    else if (k === "c") loadState("committed");
    else if (k === "m") loadState("merged");
    else if (k === "r") loadState("reverted");
    else if (k === "a") setGroupBy((g) => (g === "agent" ? null : "agent"));
    else if (k === "t") setGroupBy((g) => (g === "task" ? null : "task"));
    else if (k === "s") setSplit((v) => !v);
    else if (k === "f") setView((v) => (v === "file" ? "diff" : "file"));
    else if (k === "b") setView((v) => (v === "blame" ? "diff" : "blame"));
    else return false;
    return true;
  });

  const maxLines = () => Math.max(5, dims().height - 14);
  const width = () => dims().width - 70;
  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title={`Changed files · ${state()}`} width={44}>
        <box flexDirection="row" gap={1}>
          <For each={STATES}>
            {(s) => <Badge theme={t()} text={s[0]!.toUpperCase()} tone={s === state() ? "accent" : "muted"} />}
          </For>
          <text fg={t().muted}>{groupBy() ? `by ${groupBy()}` : ""}</text>
        </box>
        <Show
          when={entries().length}
          fallback={<EmptyState screen="diffs" theme={t()} message={`No ${state()} changes.`} />}
        >
          <For each={groups()}>
            {(g) => (
              <box flexDirection="column">
                <Show when={g.group}>
                  <text fg={t().special}>{`── ${g.group} (${g.entries.length})`}</text>
                </Show>
                <For each={g.entries.slice(0, maxLines())}>
                  {(d) => (
                    <text bg={ordered().indexOf(d) === sel() ? t().selection : undefined}>
                      <span style={{ fg: colorForAgentId(d.agentId) }}>{"● "}</span>
                      <span style={{ fg: t().fg }}>{trunc(d.path, 22)}</span>
                      <span style={{ fg: t().ok }}>{` +${d.added}`}</span>
                      <span style={{ fg: t().danger }}>{` −${d.removed}`}</span>
                      <span style={{ fg: t().muted }}>{` ${clock(d.ts)}`}</span>
                    </text>
                  )}
                </For>
              </box>
            )}
          </For>
        </Show>
      </Panel>
      <Panel
        theme={t()}
        title={
          current()
            ? `${current()!.path} · ${current()!.agentId ?? "?"} · ${current()!.taskId ?? ""} · ${view()}`
            : "Diff"
        }
        flexGrow={1}
        bottomTitle="u/c/m/r state · a/t group · j/k hunk · s split · f file · b blame"
      >
        <Show when={current()} fallback={<text fg={t().muted}>Select a change.</text>}>
          <Show when={view() === "blame"}>
            <For each={blameLines().slice(offset(), offset() + maxLines())}>
              {(l) => (
                <text>
                  <span style={{ fg: colorForAgentId(l.agentId) }}>
                    {`${(l.agentId ?? "?").padEnd(11)} ${(l.taskId ?? "").padEnd(6)}`}
                  </span>
                  <span style={{ fg: t().muted }}>{` ${String(l.line).padStart(4)} `}</span>
                  <span style={{ fg: t().fg }}>{trunc(l.text, Math.max(10, width() - 22))}</span>
                </text>
              )}
            </For>
          </Show>
          <Show when={view() === "file"}>
            <For
              each={text()
                .split("\n")
                .slice(offset(), offset() + maxLines())}
            >
              {(l, i) => (
                <text
                  fg={t().fg}
                >{`${String(offset() + i() + 1).padStart(4)} ${trunc(l, Math.max(10, width() - 5))}`}</text>
              )}
            </For>
          </Show>
          <Show when={view() === "diff"}>
            <Show
              when={split()}
              fallback={<DiffView theme={t()} diff={text()} width={width()} maxLines={maxLines()} offset={offset()} />}
            >
              <SplitDiffView theme={t()} diff={text()} width={width()} maxLines={maxLines()} offset={offset()} />
            </Show>
          </Show>
        </Show>
      </Panel>
    </box>
  );
}
