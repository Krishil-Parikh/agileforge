// Memory, graph and dataset tools for agents (TA §9.3, §13; plan P7-06, P7-14, P7-16) and the memory-pack
// provider for middleware slot 50. Reads happen locally (vault files, project_memory.sqlite in WAL mode,
// graph.json). Anything that changes project memory — promotion proposals — and DuckDB queries go to the daemon
// through `MemoryAccess`, which keeps the daemon the single writer and keeps DuckDB out of worker processes.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  buildPack,
  CodeGraph,
  type Embedder,
  type MemoryRouter,
  MemoryStore,
  type PackBudgets,
  type PromotionOutcome,
  type Proposal,
  retrieve,
} from "@agileforge/memory";
import { defineTool, type Tool, ToolError } from "@agileforge/tools";
import { z } from "zod";

export interface MemoryAccess {
  /** Owner-scoped virtual filesystem (/workspace, /project-memory, /private). */
  router: MemoryRouter;
  vaultDir: string;
  memoryDb: string;
  graphFile: string;
  embedder?: Embedder;
  /** Sends a promotion request to the daemon (TA §13.4). */
  propose(p: Proposal): Promise<PromotionOutcome>;
  /** Read-only DuckDB query, run by the daemon. */
  datasetQuery?(dataset: string, sql: string): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }>;
}

/** Lazily (re)opened read handles; graph.json is reloaded when its mtime changes (post-merge refresh). */
export class MemoryReader {
  private store: MemoryStore | null = null;
  private graphCache: { mtime: number; g: CodeGraph } | null = null;
  constructor(readonly access: MemoryAccess) {}

  db(): MemoryStore | null {
    if (!this.store && existsSync(this.access.memoryDb)) this.store = new MemoryStore(this.access.memoryDb);
    return this.store;
  }

  graph(): CodeGraph | null {
    const f = this.access.graphFile;
    if (!existsSync(f)) return null;
    const m = statSync(f).mtimeMs;
    if (this.graphCache?.mtime !== m) {
      const g = CodeGraph.load(f);
      this.graphCache = g ? { mtime: m, g } : null;
    }
    return this.graphCache?.g ?? null;
  }

  close(): void {
    this.store?.close();
    this.store = null;
  }
}

const noGraph = "No code graph yet (ingestion has not run). Use grep/glob instead.";

export function memoryTools(reader: MemoryReader): Tool[] {
  const a = reader.access;
  const outsideHint = (ctx: { checkWrite?: (p: string) => string | undefined; root: string }, file?: string) =>
    file && ctx.checkWrite?.(join(ctx.root, file)) ? " [outside your allowed paths]" : "";

  return [
    defineTool({
      name: "memory_search",
      description:
        "Search project memory (decisions, contracts, docs, dataset profiles, sprint records). Hybrid keyword + semantic when embeddings exist; keyword + graph expansion otherwise.",
      args: z.object({ query: z.string().min(2), k: z.number().int().min(1).max(20).default(8) }),
      mutates: false,
      async run(x) {
        const db = reader.db();
        if (!db) return { content: "Project memory is empty (ingestion has not run)." };
        const r = await retrieve(db, x.query, {
          k: x.k,
          ...(a.embedder ? { embedder: a.embedder } : {}),
          ...(reader.graph() ? { graph: reader.graph()! } : {}),
        });
        if (!r.hits.length) return { content: `No matches (${r.mode} search).` };
        return {
          content: [
            `${r.hits.length} results (${r.mode}):`,
            ...r.hits.map(
              (h, i) =>
                `\n[${i + 1}] /project-memory/${h.chunk.path} — ${h.chunk.heading}\n${h.chunk.text.slice(0, 600)}`,
            ),
          ].join("\n"),
        };
      },
    }),
    defineTool({
      name: "memory_read",
      description:
        "Read a memory file or list a folder: /project-memory/<path>, /private/<path> (yours only), /workspace/<path>.",
      args: z.object({ path: z.string() }),
      mutates: false,
      async run(x) {
        const r = a.router.resolve(x.path, "read");
        if (!r.ok) throw new ToolError(r.reason);
        if (!existsSync(r.realPath)) return { content: `${x.path}: not found`, isError: true };
        if (statSync(r.realPath).isDirectory())
          return {
            content:
              readdirSync(r.realPath, { withFileTypes: true })
                .map((e) => `${e.name}${e.isDirectory() ? "/" : ""}`)
                .join("\n") || "(empty)",
          };
        return { content: readFileSync(r.realPath, "utf8").slice(0, 60_000) };
      },
    }),
    defineTool({
      name: "memory_note",
      description:
        "Write a private working note (hypotheses, debugging traces, bookmarks). Only you can read it. Path is under /private/.",
      args: z.object({ path: z.string(), text: z.string(), append: z.boolean().default(false) }),
      mutates: true,
      async run(x) {
        const p = x.path.startsWith("/private") ? x.path : `/private/${x.path.replace(/^\/+/, "")}`;
        const r = a.router.resolve(p, "write");
        if (!r.ok) throw new ToolError(r.reason);
        if (r.route !== "private")
          throw new ToolError("memory_note writes private notes only; use memory_propose for project memory");
        mkdirSync(dirname(r.realPath), { recursive: true });
        const prev = x.append && existsSync(r.realPath) ? `${readFileSync(r.realPath, "utf8").trimEnd()}\n\n` : "";
        writeFileSync(r.realPath, `${prev}${x.text.trim()}\n`);
        return { content: `saved ${p}` };
      },
    }),
    defineTool({
      name: "memory_propose",
      description:
        "Propose a fact for shared project memory (a decision, contract note, or verified fact). Cite evidence (test ids, commits, file:line). Facts with code/test evidence are auto-accepted; others go to the Scrum Master.",
      args: z.object({
        path: z.string().describe("vault path, e.g. decisions/dec-0012-cache-ttl.md"),
        type: z.enum(["decision", "contract", "fact", "doc"]).default("fact"),
        title: z.string().min(3),
        body: z.string().min(10),
        evidence: z.array(z.string()).default([]),
        evidenceKind: z.enum(["test", "code", "none"]).default("none"),
        supersedes: z.string().optional(),
      }),
      mutates: true,
      async run(x, ctx) {
        const path = x.path.replace(/^\/?project-memory\//, "").replace(/^\/+/, "");
        const provenance =
          x.evidence.length && x.evidenceKind === "test"
            ? "qa_verified"
            : x.evidence.length && x.evidenceKind === "code"
              ? "ast_extracted"
              : "agent_claim";
        const body = x.evidence.length
          ? `${x.body}\n\n## Evidence\n${x.evidence.map((e) => `- ${e}`).join("\n")}`
          : x.body;
        const out = await a.propose({
          path,
          type: x.type,
          title: x.title,
          body,
          provenance,
          evidence: x.evidence,
          author: ctx.agentId ?? "agent",
          ...(ctx.taskId ? { task: ctx.taskId } : {}),
          ...(x.supersedes ? { supersedes: x.supersedes } : {}),
        });
        const msg: Record<PromotionOutcome["status"], string> = {
          accepted: "accepted into project memory",
          duplicate: "not added: duplicate of an existing note",
          quarantined: "stored as quarantined until confirmed",
          needs_review: "sent to the Scrum Master for review",
          rejected: "rejected",
        };
        return { content: `${msg[out.status]} — ${JSON.stringify(out)}`, isError: out.status === "rejected" };
      },
    }),
    defineTool({
      name: "graph_query",
      description:
        "Find symbols/files in the code graph by name (exact first, then substring). Use before grep for code navigation.",
      args: z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(30).default(10) }),
      mutates: false,
      async run(x, ctx) {
        const g = reader.graph();
        if (!g) return { content: noGraph };
        const found = g.find(x.query, x.limit);
        if (!found.length) return { content: `No graph node matches "${x.query}".` };
        return {
          content: found
            .map(
              (n) =>
                `${n.id}\n  ${n.label} (${n.kind}${n.file ? ` · ${n.file}${n.line ? `:${n.line}` : ""}` : ""})${outsideHint(ctx, n.file)}`,
            )
            .join("\n"),
        };
      },
    }),
    defineTool({
      name: "graph_neighbors",
      description: "Show what a symbol calls, is called by, contains, imports or inherits (depth 1–3).",
      args: z.object({ symbol: z.string(), depth: z.number().int().min(1).max(3).default(1) }),
      mutates: false,
      async run(x, ctx) {
        const g = reader.graph();
        if (!g) return { content: noGraph };
        const n = g.nodes.get(x.symbol) ?? g.find(x.symbol, 1)[0];
        if (!n) return { content: `No graph node matches "${x.symbol}".`, isError: true };
        const nb = g.neighbours(n.id, x.depth, 60);
        return {
          content: [
            `${n.label} (${n.kind} · ${n.file ?? ""})`,
            ...nb.map(
              (m) =>
                `${"  ".repeat(m.depth)}${m.dir === "out" ? "→" : "←"} ${m.via} ${m.node.label} (${m.node.kind}${m.node.file ? ` · ${m.node.file}` : ""})${outsideHint(ctx, m.node.file)}`,
            ),
          ].join("\n"),
        };
      },
    }),
    defineTool({
      name: "graph_path",
      description: "Shortest connection between two symbols/files in the code graph.",
      args: z.object({ from: z.string(), to: z.string() }),
      mutates: false,
      async run(x) {
        const g = reader.graph();
        if (!g) return { content: noGraph };
        const f = g.nodes.get(x.from) ?? g.find(x.from, 1)[0];
        const t = g.nodes.get(x.to) ?? g.find(x.to, 1)[0];
        if (!f || !t) return { content: `Unknown ${f ? x.to : x.from}`, isError: true };
        const p = g.path(f.id, t.id);
        if (!p) return { content: `No path between ${f.label} and ${t.label} within 8 hops.` };
        return { content: p.map((s, i) => (i === 0 ? s.node.label : `  -${s.relation}- ${s.node.label}`)).join("\n") };
      },
    }),
    defineTool({
      name: "dataset_query",
      description:
        "Read-only SQL over a profiled dataset (see /project-memory/datasets/). The dataset is the table `data`.",
      args: z.object({ dataset: z.string(), sql: z.string() }),
      mutates: false,
      async run(x) {
        if (!a.datasetQuery) return { content: "dataset_query is unavailable in this session.", isError: true };
        const r = await a.datasetQuery(x.dataset, x.sql);
        const cols = Object.keys(r.rows[0] ?? {});
        const lines = [cols.join("\t"), ...r.rows.map((row) => cols.map((c) => String(row[c] ?? "")).join("\t"))];
        return { content: `${lines.join("\n")}${r.truncated ? "\n… (truncated)" : ""}` || "(no rows)" };
      },
    }),
  ];
}

export interface PackRequest {
  taskCard: string;
  /** Target symbols/paths for graph-first context (task allowed paths, named symbols). */
  targets: string[];
  taskId?: string;
  budgets?: PackBudgets;
}

/** Builds the per-task memory pack (TA §13.5). Cached per task; recomputed every `refreshTurns` calls. */
export function memoryPackProvider(reader: MemoryReader, req: () => PackRequest | null, refreshTurns = 8) {
  let cache: { key: string; text: string; uses: number } | null = null;
  return async (): Promise<string> => {
    const r = req();
    if (!r) return "";
    const key = `${r.taskId ?? ""}|${r.taskCard.length}`;
    if (cache && cache.key === key && cache.uses++ < refreshTurns) return cache.text;
    const a = reader.access;
    const read = (p: string) => (existsSync(join(a.vaultDir, p)) ? readFileSync(join(a.vaultDir, p), "utf8") : "");
    const db = reader.db();
    const g = reader.graph();
    const query = `${r.taskCard.slice(0, 600)} ${r.targets.join(" ")}`;
    const hits = db
      ? (
          await retrieve(db, query, {
            k: 8,
            ...(a.embedder ? { embedder: a.embedder } : {}),
            ...(g ? { graph: g } : {}),
          })
        ).hits
      : [];
    const contracts = hits
      .filter((h) => h.chunk.path.startsWith("contracts/"))
      .map((h) => ({ name: h.chunk.path, text: h.chunk.text }));
    const priv = a.router.privateDir;
    const privateNotes = existsSync(priv)
      ? readdirSync(priv, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile() && e.name.endsWith(".md"))
          .map((e) => join(e.parentPath, e.name))
          .map((f) => ({ f, m: statSync(f).mtimeMs, text: readFileSync(f, "utf8") }))
          .filter((n) => !r.taskId || n.text.includes(r.taskId) || Date.now() - n.m < 6 * 3600_000)
          .sort((x, y) => y.m - x.m)
          .slice(0, 4)
          .map((n) => ({ path: `/private/${n.f.slice(priv.length + 1).replace(/\\/g, "/")}`, text: n.text }))
      : [];
    const pack = buildPack(
      {
        constraints: read("constraints.md"),
        hot: read("hot.md"),
        contracts,
        ...(g ? { graph: g.contextFor(r.targets) } : {}),
        hits: hits.filter((h) => !h.chunk.path.startsWith("contracts/")),
        privateNotes,
      },
      r.budgets,
    );
    cache = { key, text: pack.text, uses: 1 };
    return pack.text;
  };
}
