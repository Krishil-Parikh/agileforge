// `agileforge start|ingest-report|memory|graph` — CLI equivalents of the wizard start, Ingestion, Memory and
// Knowledge graph screens (design §12).
import { register } from "../registry.ts";
import { dim, green, table } from "../table.ts";

function usage(out: (s: string) => void, text: string): number {
  out(text);
  return 2;
}

register("start", {
  usage: "start <project> [--wait]",
  summary: "begin the lifecycle: preflight → ingestion → …",
  async run({ client, args, out }) {
    if (!args[0]) return usage(out, "usage: agileforge start <project> [--wait]");
    const r = await client.post<{ phase: string }>(`/projects/${args[0]}/start`, { wait: args.includes("--wait") });
    out(`${green("started")} · phase ${r.phase}`);
    return 0;
  },
});

register("ingest-report", {
  usage: "ingest-report <project>",
  summary: "show the last ingestion report",
  async run({ client, args, out }) {
    if (!args[0]) return usage(out, "usage: agileforge ingest-report <project>");
    const { report: r } = await client.get<{
      report: null | {
        stack: { tags: string[] };
        graph: { producer: string; files: number; nodes: number; edges: number };
        memory: { notes: number; chunks: number; embedModel: string | null };
        datasets: Array<{ name: string; rows: number; columns: number }>;
        degraded: string[];
      };
    }>(`/projects/${args[0]}/ingest`);
    if (!r) {
      out("no ingestion yet");
      return 1;
    }
    out(`stack: ${r.stack.tags.join(", ") || "none"}`);
    out(`graph (${r.graph.producer}): ${r.graph.files} files · ${r.graph.nodes} nodes · ${r.graph.edges} edges`);
    out(
      `memory: ${r.memory.notes} notes · ${r.memory.chunks} chunks · ${r.memory.embedModel ?? "keyword + graph only"}`,
    );
    for (const d of r.datasets) out(`dataset ${d.name}: ${d.rows} rows × ${d.columns} cols`);
    if (r.degraded.length) out(dim(`degraded: ${r.degraded.join(", ")}`));
    return 0;
  },
});

register("memory", {
  usage: "memory <project> <query…>",
  summary: "search project memory",
  async run({ client, args, out }) {
    const [p, ...q] = args;
    if (!p || !q.length) return usage(out, "usage: agileforge memory <project> <query…>");
    const r = await client.get<{ mode: string; hits: Array<{ path: string; heading: string; text: string }> }>(
      `/projects/${p}/memory/search?q=${encodeURIComponent(q.join(" "))}`,
    );
    out(dim(`${r.hits.length} results (${r.mode})`));
    for (const h of r.hits) out(`${green(h.path)} — ${h.heading}\n  ${h.text.replace(/\s+/g, " ").slice(0, 160)}`);
    return 0;
  },
});

register("graph", {
  usage: "graph <project> <symbol> [--to <symbol>]",
  summary: "code-graph neighbours of a symbol, or the path to another",
  async run({ client, args, out }) {
    const [p, sym] = args;
    if (!p || !sym) return usage(out, "usage: agileforge graph <project> <symbol> [--to <symbol>]");
    const to = args[args.indexOf("--to") + 1];
    if (args.includes("--to") && to) {
      const r = await client.get<{ path: Array<{ node: { label: string }; relation: string | null }> | null }>(
        `/projects/${p}/graph?from=${encodeURIComponent(sym)}&to=${encodeURIComponent(to)}`,
      );
      out(
        r.path
          ? r.path.map((s) => (s.relation ? `  -${s.relation}→ ${s.node.label}` : s.node.label)).join("\n")
          : "no path",
      );
      return 0;
    }
    const r = await client.get<{
      node: { label: string; file?: string };
      neighbours: Array<{ node: { label: string; file?: string }; via: string; dir: string }>;
    }>(`/projects/${p}/graph?id=${encodeURIComponent(sym)}`);
    out(`${r.node.label} ${dim(r.node.file ?? "")}`);
    out(
      table(
        ["dir", "relation", "symbol", "file"],
        r.neighbours.map((n) => [n.dir === "out" ? "→" : "←", n.via, n.node.label, n.node.file ?? ""]),
      ),
    );
    return 0;
  },
});
