// Ingestion pipeline (TA §12.4): vault skeleton → stack → code graph → datasets → documents → index + embed →
// index.md/hot.md → lint. Progress is reported per stage (the TUI Ingestion screen renders it). The orchestrator
// runs this in the `Ingesting` phase, then emits `ingest.completed` and takes the `post_ingestion` checkpoint.
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative } from "node:path";
import type { SemanticLLM } from "@agileforge/graphify";
import {
  type Embedder,
  ensureVault,
  indexVault,
  type LintIssue,
  lintVault,
  MemoryStore,
  reembed,
  serializeNote,
  writeGenerated,
} from "@agileforge/memory";
import { DATASET_EXTENSIONS, writeProfile } from "./datasets.ts";
import { type Describe, ingestDocument } from "./docs.ts";
import { repoFiles } from "./files.ts";
import { buildGraph } from "./graph.ts";
import { detectStack, type StackReport } from "./stack.ts";

/** Where uploaded datasets that live outside the project are copied (committed with the vault after ingestion). */
export const DATASETS_DIR = "datasets";

/**
 * An uploaded dataset as the project sees it. A file outside the repo is copied to `datasets/<name>` so profiles,
 * dataset_query and the developers' code all use a repo-relative path. Live run: the profile pointed at the SME's
 * own folder and the developer hard-coded `C:/Users/<sme>/…/seed_books.csv` into the app.
 */
export function importDataset(repo: string, f: string): { abs: string; rel: string } {
  const abs = isAbsolute(f) ? f : join(repo, f);
  const inside = relative(repo, abs);
  if (inside && !inside.startsWith("..") && !isAbsolute(inside)) return { abs, rel: inside.replace(/\\/g, "/") };
  const rel = `${DATASETS_DIR}/${basename(abs)}`;
  const dest = join(repo, rel);
  mkdirSync(join(repo, DATASETS_DIR), { recursive: true });
  if (!existsSync(dest)) copyFileSync(abs, dest);
  return { abs: dest, rel };
}

export const STAGES = ["vault", "stack", "graph", "datasets", "documents", "index", "embed", "lint"] as const;
export type Stage = (typeof STAGES)[number];

export interface IngestOptions {
  repo: string;
  memoryDb: string;
  problemStatement?: string;
  constraints?: string[];
  documents?: string[];
  datasets?: string[];
  /** Also profile datasets found inside the repo (≤ 10, ≤ 2 GB each). Default true. */
  scanRepoDatasets?: boolean;
  embedder?: Embedder;
  describe?: Describe;
  /** Optional Graphify semantic pass over documents (the `cheap` model; returns JSON graph fragments). */
  graphLLM?: SemanticLLM;
  onProgress?: (stage: Stage, pct: number, detail?: string) => void;
}

export interface IngestReport {
  stack: StackReport;
  graph: {
    producer: string;
    nodes: number;
    edges: number;
    files: number;
    communities: number;
    reason?: string;
    cache?: { hits: number; misses: number };
    tokens?: { input: number; output: number };
  };
  datasets: Array<{ name: string; rows: number; columns: number; note: string }>;
  documents: Array<{ note: string; kind: string }>;
  memory: { notes: number; chunks: number; embedded: number; embedModel: string | null };
  degraded: string[];
  lint: LintIssue[];
  errors: Array<{ stage: Stage; item: string; error: string }>;
  durationMs: number;
}

export async function runIngestion(o: IngestOptions): Promise<IngestReport> {
  const t0 = Date.now();
  const p = o.onProgress ?? (() => {});
  const vault = join(o.repo, ".team-memory");
  const errors: IngestReport["errors"] = [];
  const degraded: string[] = [];

  p("vault", 0);
  ensureVault(vault, {
    ...(o.problemStatement ? { problemStatement: o.problemStatement } : {}),
    ...(o.constraints ? { constraints: o.constraints } : {}),
  });
  p("vault", 100);

  p("stack", 0);
  const files = repoFiles(o.repo);
  const stack = detectStack(o.repo, files);
  writeFileSync(
    join(vault, "docs", "stack.md"),
    serializeNote(
      { id: "stack", type: "doc", provenance: "ast_extracted", title: "Detected stack", tags: stack.tags },
      `# Detected stack\n\nTags: ${stack.tags.map((t) => `\`${t}\``).join(", ") || "_none (greenfield)_"}\n\n## Languages\n${
        Object.entries(stack.languages)
          .sort((a, b) => b[1] - a[1])
          .map(([l, n]) => `- ${l}: ${n} files`)
          .join("\n") || "_none_"
      }\n\n## Lanes\n${
        Object.entries(stack.lanes)
          .map(([l, t]) => `- ${l}: ${t.join(", ")}`)
          .join("\n") || "_none_"
      }\n\nManifests: ${stack.manifests.join(", ") || "_none_"}. See [[GRAPH_REPORT]].`,
    ),
  );
  p("stack", 100, stack.tags.join(", "));

  p("graph", 0);
  let g: Awaited<ReturnType<typeof buildGraph>> | null = null;
  try {
    g = await buildGraph(o.repo, {
      ...(o.graphLLM ? { llm: o.graphLLM } : {}),
      onProgress: (d, t) => p("graph", Math.round((d / Math.max(1, t)) * 100), `${d}/${t} files`),
    });
  } catch (e) {
    // The built-in Graphify failed (e.g. a grammar failed to load): memory still works, graph tools say so.
    degraded.push("no_graphify");
    errors.push({ stage: "graph", item: o.repo, error: String(e instanceof Error ? e.message : e) });
  }
  p("graph", 100, g ? `${g.graph.size.nodes} nodes · ${g.communities} communities` : "failed");

  p("datasets", 0);
  const dsFiles = [
    ...(o.datasets ?? []).map((f) => importDataset(o.repo, f)),
    ...(o.scanRepoDatasets === false
      ? []
      : files
          .filter(
            (f) =>
              DATASET_EXTENSIONS.has(extname(f).toLowerCase()) &&
              !/package(-lock)?\.json$|tsconfig|\.vscode|biome|\.eslintrc/i.test(f),
          )
          .filter((f) => [".csv", ".tsv", ".parquet", ".jsonl", ".ndjson", ".xlsx"].includes(extname(f).toLowerCase()))
          .filter((f) => statSync(join(o.repo, f)).size < 2 * 1024 ** 3)
          .slice(0, 10)
          .map((f) => ({ abs: join(o.repo, f), rel: f }))),
  ];
  const datasets: IngestReport["datasets"] = [];
  for (const [i, d] of dsFiles.entries()) {
    try {
      const r = await writeProfile(o.repo, d.abs, d.rel);
      datasets.push({
        name: r.profile.name,
        rows: r.profile.rows,
        columns: r.profile.columns.length,
        note: `datasets/${r.profile.name}.md`,
      });
    } catch (e) {
      errors.push({ stage: "datasets", item: d.rel, error: String(e instanceof Error ? e.message : e) });
    }
    p("datasets", Math.round(((i + 1) / dsFiles.length) * 100), d.rel);
  }
  p("datasets", 100);

  p("documents", 0);
  const documents: IngestReport["documents"] = [];
  for (const [i, f] of (o.documents ?? []).entries()) {
    try {
      if (!existsSync(f)) throw new Error("file not found");
      const r = await ingestDocument(o.repo, f, o.describe);
      documents.push({ note: r.note, kind: r.kind });
    } catch (e) {
      errors.push({ stage: "documents", item: f, error: String(e instanceof Error ? e.message : e) });
    }
    p("documents", Math.round(((i + 1) / (o.documents?.length ?? 1)) * 100), f);
  }
  p("documents", 100);

  p("index", 0);
  writeGenerated(vault);
  const store = new MemoryStore(o.memoryDb);
  try {
    const idx = indexVault(store, vault);
    p("index", 100, `${idx.chunks} chunks`);

    p("embed", 0);
    let embedded = 0;
    let embedModel: string | null = null;
    if (o.embedder) {
      const r = await reembed(store, o.embedder).catch(() => null);
      embedded = r?.embedded ?? 0;
      embedModel = r?.model ?? null;
    }
    if (!embedModel) degraded.push("no_embeddings");
    p("embed", 100, embedModel ? `${embedded} vectors (${embedModel})` : "keyword + graph only");

    p("lint", 0);
    const lint = lintVault(vault);
    p("lint", 100, `${lint.length} issues`);
    const s = g ? { ...g.graph.size, communities: g.communities } : { nodes: 0, edges: 0, files: 0, communities: 0 };
    return {
      stack,
      graph: { producer: g?.producer ?? "none", ...s, ...(g ? { cache: g.cache, tokens: g.tokens } : {}) },
      datasets,
      documents,
      memory: { notes: idx.notes, chunks: idx.chunks, embedded, embedModel },
      degraded,
      lint,
      errors,
      durationMs: Date.now() - t0,
    };
  } finally {
    store.close();
  }
}

/** After a merge into `integrated`: refresh the graph for changed files and re-index the vault (TA §12.4). */
export async function refreshAfterMerge(o: {
  repo: string;
  memoryDb: string;
  changedFiles: string[];
  embedder?: Embedder;
  graphLLM?: SemanticLLM;
}) {
  const g = await buildGraph(o.repo, { changedFiles: o.changedFiles, ...(o.graphLLM ? { llm: o.graphLLM } : {}) });
  const vault = join(o.repo, ".team-memory");
  writeGenerated(vault);
  const store = new MemoryStore(o.memoryDb);
  try {
    indexVault(store, vault);
    if (o.embedder) await reembed(store, o.embedder, { maxBatches: 8 }).catch(() => null);
  } finally {
    store.close();
  }
  return { producer: g.producer, ...g.graph.size, incremental: g.incremental, cache: g.cache };
}
