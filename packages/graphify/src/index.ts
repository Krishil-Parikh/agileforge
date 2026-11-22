// AgileForge's Graphify: a TypeScript port of Graphify-Labs/graphify (see NOTICE, README.md).
// Pipeline (ARCHITECTURE.md): detect() → extract() → build() → cluster() → analyze → report.generate() → to_json.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { godNodes, suggestQuestions, surprisingConnections } from "./analyze.ts";
import { build } from "./build.ts";
import { AstCache, fileHash } from "./cache.ts";
import { cluster, labelCommunitiesByHub, scoreAll } from "./cluster.ts";
import { type Detection, detect } from "./detect.ts";
import { type GraphJson, toJson, writeJson } from "./export.ts";
import { extractFile, type FileExtraction } from "./extract/engine.ts";
import { type DocExtraction, extractMarkdown } from "./extract/markdown.ts";
import type { Graph } from "./graph.ts";
import { generate } from "./report.ts";
import { type SemanticLLM, semanticExtract } from "./semantic.ts";

export * from "./analyze.ts";
export { build } from "./build.ts";
export { AstCache, fileHash } from "./cache.ts";
export * from "./cluster.ts";
export { type Detection, detect } from "./detect.ts";
export * from "./export.ts";
export { extractFile, shortenRationale } from "./extract/engine.ts";
export { CODE_EXTENSIONS, fileCategory } from "./extract/languages.ts";
export { extractMarkdown } from "./extract/markdown.ts";
export * from "./graph.ts";
export { fileStem, makeId, normalizeId } from "./ids.ts";
export * from "./query.ts";
export { generate as generateReport } from "./report.ts";
export { extractionPrompt, type SemanticLLM, semanticExtract } from "./semantic.ts";
export { GraphServer, serveStdio, TOOLS } from "./serve.ts";

export interface GraphifyOptions {
  /** Output directory (default <root>/graphify-out). */
  out?: string;
  /** Optional semantic pass for documents (Graphify's LLM extraction); omitted = code-only + structural docs. */
  llm?: SemanticLLM;
  resolution?: number;
  excludeHubsPercentile?: number;
  exclude?: string[];
  commit?: string | null;
  onProgress?: (stage: string, done: number, total: number) => void;
}

export interface GraphifyResult {
  G: Graph;
  communities: Map<number, string[]>;
  labels: Map<number, string>;
  detection: Detection;
  json: GraphJson;
  report: string;
  graphPath: string;
  reportPath: string;
  cache: { hits: number; misses: number };
  tokens: { input: number; output: number };
}

/** Full build (Graphify `extract`): every stage, AST cache reused for unchanged files. */
export async function graphify(root: string, o: GraphifyOptions = {}): Promise<GraphifyResult> {
  const out = o.out ?? join(root, "graphify-out");
  mkdirSync(out, { recursive: true });
  const progress = o.onProgress ?? (() => {});
  const detection = detect(root, o.exclude ? { exclude: o.exclude } : {});
  const cache = new AstCache(out);
  const code: FileExtraction[] = [];
  const total = detection.files.code.length;
  for (const [i, f] of detection.files.code.entries()) {
    const h = fileHash(join(root, f));
    let x = cache.get<FileExtraction>(f, h);
    if (!x) {
      x = await extractFile(root, f).catch(() => null);
      if (x) cache.put(f, h, x);
    }
    if (x) code.push(x);
    if (i % 25 === 0 || i === total - 1) progress("extract", i + 1, total);
  }
  const docs: DocExtraction[] = detection.files.document
    .filter((f) => /\.(md|markdown|mdx|txt|rst)$/i.test(f))
    .map((f) => extractMarkdown(root, f));
  const G = build({ code, docs });
  const tokens = { input: 0, output: 0 };
  if (o.llm) {
    const symbols = new Map<string, string>();
    for (const c of code) for (const d of c.defs) if (!symbols.has(d.name)) symbols.set(d.name, d.id);
    for (const [i, f] of detection.files.document.entries()) {
      const r = await semanticExtract(root, f, null, o.llm, symbols, cache).catch(() => null);
      if (!r) continue;
      tokens.input += r.tokens.input;
      tokens.output += r.tokens.output;
      for (const n of r.nodes) G.addNode(n);
      for (const e of r.edges) G.addEdge(e);
      progress("semantic", i + 1, detection.files.document.length);
    }
  }
  progress("cluster", 0, 1);
  const communities = cluster(G, {
    ...(o.resolution !== undefined ? { resolution: o.resolution } : {}),
    ...(o.excludeHubsPercentile !== undefined ? { excludeHubsPercentile: o.excludeHubsPercentile } : {}),
  });
  const labels = labelCommunitiesByHub(G, communities);
  for (const [cid, ns] of communities)
    for (const n of ns) {
      const node = G.nodes.get(n);
      if (node) {
        node.community = cid;
        node.community_name = labels.get(cid)!;
      }
    }
  progress("cluster", 1, 1);
  const cohesion = scoreAll(G, communities);
  const gods = godNodes(G, 10, o.excludeHubsPercentile);
  const surprises = surprisingConnections(G, communities, 5);
  const questions = suggestQuestions(G, communities, labels);
  const report = generate({
    G,
    communities,
    cohesion,
    labels,
    gods,
    surprises,
    detection,
    tokenCost: tokens,
    root,
    questions,
    builtAtCommit: o.commit ?? null,
  });
  const json = toJson(G, communities, labels, { commit: o.commit ?? null });
  const graphPath = join(out, "graph.json");
  const reportPath = join(out, "GRAPH_REPORT.md");
  writeJson(graphPath, json);
  writeFileSync(reportPath, report);
  writeFileSync(
    join(out, ".graphify_analysis.json"),
    JSON.stringify(
      { gods, surprises, questions, cohesion: Object.fromEntries(cohesion), labels: Object.fromEntries(labels) },
      null,
      1,
    ),
  );
  progress("report", 1, 1);
  return {
    G,
    communities,
    labels,
    detection,
    json,
    report,
    graphPath,
    reportPath,
    cache: { hits: cache.hits, misses: cache.misses },
    tokens,
  };
}

/** Graphify `update`: re-extract only changed files (cache by hash) and rebuild downstream stages. */
export function update(root: string, o: GraphifyOptions = {}): Promise<GraphifyResult> {
  return graphify(root, o);
}

export const graphExists = (out: string) => existsSync(join(out, "graph.json"));
