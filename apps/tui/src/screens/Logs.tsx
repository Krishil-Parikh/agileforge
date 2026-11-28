// Logs: the complete call trace. Every LLM call (exact prompt, context and tools sent, full answer), every tool call
// (full arguments and result) and every memory call (query and what came back). List on the left, the selected
// record in full on the right (scroll with PgUp/PgDn or [ ]).
import type { TraceRecord } from "@agileforge/shared";
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { App } from "../app.ts";
import { EmptyState, KeyHints, Panel } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";

type Row = Omit<TraceRecord, "input" | "output"> & { preview: string };
type Filter = "all" | "llm" | "tool" | "memory";
const FILTERS: Filter[] = ["all", "llm", "tool", "memory"];

const time = (ts: number) => new Date(ts).toLocaleTimeString();
const ms = (n?: number) => (n === undefined ? "" : n < 1000 ? `${n}ms` : `${(n / 1000).toFixed(1)}s`);

/** A full record as plain lines: LLM messages role by role, everything else as indented JSON. */
export function recordLines(r: TraceRecord): string[] {
  const out: string[] = [];
  const push = (s: string) => out.push(...s.split("\n"));
  push(
    `${r.kind.toUpperCase()} · ${r.name} · ${r.agentId ?? "-"}${r.taskId ? ` · ${r.taskId}` : ""} · ${ms(r.durationMs)}`,
  );
  push(new Date(r.ts).toISOString());
  if (r.meta && Object.keys(r.meta).length) push(`meta ${JSON.stringify(r.meta)}`);
  if (r.error) push(`ERROR ${r.error}`);
  const text = (c: unknown): string =>
    typeof c === "string"
      ? c
      : Array.isArray(c)
        ? c
            .map((p: { type?: string; text?: string }) =>
              p?.type === "text" && typeof p.text === "string" ? p.text : JSON.stringify(p, null, 2),
            )
            .join("\n")
        : JSON.stringify(c, null, 2);
  if (r.kind === "llm") {
    const {
      messages = [],
      tools = [],
      ...params
    } = (r.input ?? {}) as {
      messages?: { role: string; content: unknown }[];
      tools?: { name: string }[];
    };
    push("");
    push("━━ REQUEST ━━");
    push(`params ${JSON.stringify(params)}`);
    if (tools.length) push(`tools ${tools.map((t) => t.name).join(", ")}`);
    for (const m of messages) {
      push("");
      push(`┃ ${m.role}`);
      push(text(m.content));
    }
    const o = (r.output ?? {}) as { text?: string; reasoning?: string; toolCalls?: unknown[] };
    push("");
    push("━━ RESPONSE ━━");
    if (o.reasoning) push(`(thinking) ${o.reasoning}`);
    if (o.text) push(o.text);
    if (o.toolCalls?.length) push(JSON.stringify(o.toolCalls, null, 2));
  } else {
    push("");
    push("━━ INPUT ━━");
    push(JSON.stringify(r.input, null, 2));
    push("");
    push("━━ OUTPUT ━━");
    const o = r.output as { content?: unknown } | undefined;
    push(o && typeof o === "object" && "content" in o ? text(o.content) : text(o));
  }
  return out;
}

export function Logs(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [filter, setFilter] = createSignal<Filter>("all");
  const [rows, setRows] = createSignal<Row[]>([]);
  const [sel, setSel] = createSignal(0);
  const [lines, setLines] = createSignal<string[]>([]);
  const [scroll, setScroll] = createSignal(0);
  const [follow, setFollow] = createSignal(true);
  const base = () => `/projects/${app.projectId()}/traces`;
  const bodyHeight = () => Math.max(8, dims().height - 10);

  const load = () => {
    if (!app.projectId()) return;
    const q = new URLSearchParams({ summary: "1", limit: "300" });
    if (filter() !== "all") q.set("kind", filter());
    void app.api
      .get<Row[]>(`${base()}?${q}`)
      .then((rs) => {
        const newest = [...rs].reverse(); // newest first
        setRows(newest);
        if (follow()) setSel(0);
        else setSel((s) => Math.min(s, Math.max(0, newest.length - 1)));
      })
      .catch(() => undefined);
  };
  const open = () => {
    const r = rows()[sel()];
    if (!r) return;
    void app.api
      .get<TraceRecord | null>(`${base()}?id=${encodeURIComponent(r.id)}&limit=2000`)
      .then((full) => {
        setLines(full ? recordLines(full) : ["(record no longer on disk)"]);
        setScroll(0);
      })
      .catch((e) => app.notify(String(e), "error"));
  };
  onMount(load);
  const timer = setInterval(() => follow() && load(), 3000);
  onCleanup(() => clearInterval(timer));

  registerScreenKeys("logs", (k) => {
    if (k === "up" || k === "k") {
      setFollow(false);
      setSel((s) => Math.max(0, s - 1));
    } else if (k === "down" || k === "j") {
      setFollow(false);
      setSel((s) => Math.min(rows().length - 1, s + 1));
    } else if (k === "return" || k === "enter") open();
    else if (k === "pagedown" || k === "]")
      setScroll((s) => Math.min(Math.max(0, lines().length - 5), s + bodyHeight() - 2));
    else if (k === "pageup" || k === "[") setScroll((s) => Math.max(0, s - bodyHeight() + 2));
    else if (k === "f") {
      setFilter((f) => FILTERS[(FILTERS.indexOf(f) + 1) % FILTERS.length]!);
      setSel(0);
      load();
    } else if (k === "F") {
      setFollow((x) => !x);
      load();
    } else if (k === "r") load();
    else return false;
    return true;
  });

  const kindColor = (kind: string) =>
    kind === "llm" ? t().special : kind === "memory" ? t().info : kind === "tool" ? t().ok : t().muted;
  const lineColor = (l: string) =>
    l.startsWith("━━") ? t().accent : l.startsWith("┃") ? t().special : l.startsWith("ERROR") ? t().danger : t().fg;
  const listHeight = () => Math.max(6, dims().height - 9);
  const window = () => {
    const h = listHeight();
    const start = Math.max(0, Math.min(sel() - Math.floor(h / 2), rows().length - h));
    return { start, items: rows().slice(start, start + h) };
  };

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title={`Calls · ${filter()}${follow() ? " · live" : ""}`} width={64}>
        <box flexDirection="row" gap={2}>
          <For each={FILTERS}>{(f) => <text fg={f === filter() ? t().accent : t().muted}>{f}</text>}</For>
        </box>
        <Show
          when={rows().length}
          fallback={
            <EmptyState
              theme={t()}
              message="No calls yet. Every LLM, tool and memory call lands here in full as the team works."
              hint="also: virtualpod logs --full"
            />
          }
        >
          <For each={window().items}>
            {(r, i) => (
              <box flexDirection="column">
                <text bg={window().start + i() === sel() ? t().selection : undefined}>
                  <span style={{ fg: t().muted }}>{`${time(r.ts)} `}</span>
                  <span style={{ fg: kindColor(r.kind) }}>{r.kind.padEnd(6)}</span>
                  <span style={{ fg: r.ok === false ? t().danger : t().ok }}>{r.ok === false ? "✗ " : "✓ "}</span>
                  <span style={{ fg: t().fg }}>{`${r.name}`.slice(0, 22).padEnd(23)}</span>
                  <span style={{ fg: t().muted }}>{`${(r.agentId ?? "").slice(0, 12)} ${ms(r.durationMs)}`}</span>
                </text>
              </box>
            )}
          </For>
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["j/k", "move"],
            ["⏎", "open"],
            ["f", "filter"],
            ["F", "live"],
            ["[ ]", "scroll"],
          ]}
        />
      </Panel>
      <Panel theme={t()} title="Full record" flexGrow={1}>
        <Show
          when={lines().length}
          fallback={
            <Show
              when={rows()[sel()]}
              fallback={<EmptyState theme={t()} message="Select a call and press enter to see everything." />}
            >
              {(r: () => Row) => (
                <box flexDirection="column">
                  <text fg={t().muted}>{`${r().kind} · ${r().name} — press enter for the full record`}</text>
                  <text fg={t().fg}>{r().preview}</text>
                </box>
              )}
            </Show>
          }
        >
          <For each={lines().slice(scroll(), scroll() + bodyHeight())}>
            {(l) => <text fg={lineColor(l)}>{l.length ? l : " "}</text>}
          </For>
          <text
            fg={t().muted}
          >{`lines ${scroll() + 1}–${Math.min(lines().length, scroll() + bodyHeight())} of ${lines().length}`}</text>
        </Show>
      </Panel>
    </box>
  );
}
