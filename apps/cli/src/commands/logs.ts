// `virtualpod logs` — the full call trace of a project: every LLM call (exact prompt in, full answer out), every
// tool call (full arguments and result) and every memory call (query and what came back).
import type { TraceRecord } from "@agileforge/shared";
import { register } from "../registry.ts";
import { bold, dim, green, red, yellow } from "../table.ts";
import { resolveProject } from "./catalog.ts";

const USAGE = `usage: virtualpod logs [project] [--kind llm,tool,memory] [--agent <id>] [--task <id>] [--grep <text>]
                       [--limit N] [--full | --json] [--follow]
  list view by default; --full prints every record's complete input and output; --json prints raw records;
  --follow keeps printing new calls as they happen.`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

const KIND_COLOR: Record<string, (s: string) => string> = { llm: yellow, tool: green, memory: bold, http: dim };
const time = (ts: number) => new Date(ts).toLocaleTimeString();
const ms = (n: number | undefined) => (n === undefined ? "" : n < 1000 ? `${n}ms` : `${(n / 1000).toFixed(1)}s`);

function line(r: TraceRecord & { preview?: string }): string {
  const kind = (KIND_COLOR[r.kind] ?? dim)(r.kind.padEnd(6));
  const who = `${r.agentId ?? "-"}${r.taskId ? `/${r.taskId}` : ""}`.padEnd(18);
  const status = r.ok === false ? red("✗") : green("✓");
  const model = typeof r.meta?.model === "string" ? dim(` ${r.meta.model}`) : "";
  return `${dim(time(r.ts))} ${kind} ${status} ${who} ${bold(r.name)}${model} ${dim(ms(r.durationMs))}\n    ${dim(
    (r.preview ?? "").slice(0, 200),
  )}${r.error ? `\n    ${red(r.error.slice(0, 300))}` : ""}`;
}

/** The complete record, readable: LLM messages role by role, tools and memory as pretty JSON. */
export function formatFull(r: TraceRecord): string {
  const out = [
    `${bold(`── ${r.kind} · ${r.name}`)} ${dim(`${new Date(r.ts).toISOString()} · ${r.agentId ?? "-"} · ${r.taskId ?? "no task"} · ${ms(r.durationMs)} · id ${r.id}`)}`,
  ];
  if (r.meta && Object.keys(r.meta).length) out.push(dim(`meta: ${JSON.stringify(r.meta)}`));
  if (r.kind === "llm") {
    const inp = r.input as { messages?: { role: string; content: unknown }[]; tools?: { name: string }[] } & Record<
      string,
      unknown
    >;
    const { messages = [], tools = [], ...params } = inp ?? {};
    out.push(yellow("▼ REQUEST"), dim(`params: ${JSON.stringify(params)}`));
    if (tools.length) out.push(dim(`tools offered: ${tools.map((t) => t.name).join(", ")}`));
    for (const m of messages) out.push(bold(`[${m.role}]`), renderContent(m.content));
    const o = (r.output ?? {}) as { text?: string; reasoning?: string; toolCalls?: unknown[] };
    out.push(yellow("▲ RESPONSE"));
    if (o.reasoning) out.push(dim(`(reasoning) ${o.reasoning}`));
    if (o.text) out.push(o.text);
    if (o.toolCalls?.length) out.push(JSON.stringify(o.toolCalls, null, 2));
  } else {
    out.push(yellow("▼ INPUT"), JSON.stringify(r.input, null, 2), yellow("▲ OUTPUT"), renderContent(r.output));
  }
  if (r.error) out.push(red(`error: ${r.error}`));
  return out.join("\n");
}

function renderContent(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c))
    return c
      .map((p: { type?: string; text?: string }) =>
        p?.type === "text" && typeof p.text === "string" ? p.text : JSON.stringify(p, null, 2),
      )
      .join("\n");
  if (c && typeof c === "object" && typeof (c as { content?: unknown }).content === "string") {
    const { content, ...rest } = c as { content: string };
    return Object.keys(rest).length ? `${content}\n${dim(JSON.stringify(rest, null, 2))}` : content;
  }
  return JSON.stringify(c, null, 2);
}

register("logs", {
  usage: "logs [project] [--kind …] [--full] [--follow]",
  summary: "every LLM / tool / memory call with full input and output",
  async run({ client, args, out }) {
    if (args.includes("--help") || args.includes("-h")) {
      out(USAGE);
      return 0;
    }
    const positional = args.filter(
      (a, i) =>
        !a.startsWith("--") &&
        !(i > 0 && args[i - 1]!.startsWith("--") && !["--full", "--json", "--follow"].includes(args[i - 1]!)),
    );
    const id = await resolveProject(client, flag(args, "project") ?? positional[0]);
    const full = args.includes("--full");
    const raw = args.includes("--json");
    const q = new URLSearchParams();
    for (const k of ["kind", "agent", "task"]) if (flag(args, k)) q.set(k, flag(args, k)!);
    if (flag(args, "grep")) q.set("q", flag(args, "grep")!);
    q.set("limit", flag(args, "limit") ?? (full ? "20" : "100"));
    if (!full && !raw) q.set("summary", "1");
    const show = (rs: (TraceRecord & { preview?: string })[]) => {
      for (const r of rs) out(raw ? JSON.stringify(r) : full ? `${formatFull(r)}\n` : line(r));
    };
    let rs = await client.get<(TraceRecord & { preview?: string })[]>(`/projects/${id}/traces?${q}`);
    if (!rs.length && !args.includes("--follow")) out(dim("no calls traced yet for this project"));
    show(rs);
    if (!args.includes("--follow")) return 0;
    let since = rs.at(-1)?.ts ?? Date.now();
    const seen = new Set(rs.map((r) => r.id));
    for (;;) {
      await Bun.sleep(1500);
      q.set("since", String(since));
      rs = (await client.get<(TraceRecord & { preview?: string })[]>(`/projects/${id}/traces?${q}`)).filter(
        (r) => !seen.has(r.id),
      );
      for (const r of rs) seen.add(r.id);
      show(rs);
      since = rs.at(-1)?.ts ?? since;
    }
  },
});
