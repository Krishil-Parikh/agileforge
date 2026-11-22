// Port of Graphify's semantic extraction pass (graphify/llm.py + the extraction spec in skill.md): documents,
// papers and images are sent to a model that returns graph fragments ({nodes, edges}) — concepts, the code
// symbols a document explains, and the WHY behind them. Results are cached by file hash like Graphify's semantic
// cache. The model is injected (AgileForge passes its `cheap` profile), so this module never holds a key.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AstCache } from "./cache.ts";
import { fileHash } from "./cache.ts";
import type { Confidence, Extraction, GEdge, GNode } from "./graph.ts";
import { fileStem, makeId } from "./ids.ts";

export type SemanticLLM = (prompt: string) => Promise<string>;

/** Condensed from Graphify's extraction spec: JSON only, provenance per edge, no invented code symbols. */
export function extractionPrompt(file: string, text: string, knownSymbols: string[]): string {
  return [
    "You extract a knowledge graph fragment from one document.",
    "Respond only with a valid JSON object. Do not include any explanation, markdown, or surrounding text.",
    'Schema: {"nodes":[{"id":string,"label":string,"rationale"?:string}],"edges":[{"source":string,"target":string,"relation":string,"confidence":"EXTRACTED"|"INFERRED"|"AMBIGUOUS","confidence_score"?:number}]}',
    "Rules:",
    "- Nodes are the document's key concepts, decisions, requirements and components (at most 25).",
    "- Use relation names like explains, implements, depends_on, decides, constrains, conceptually_related_to, cites.",
    "- EXTRACTED: stated in the text. INFERRED: implied (give confidence_score 0-1). AMBIGUOUS: unclear.",
    "- To link to code, use the exact symbol name from KNOWN_SYMBOLS as the edge target; never invent symbols.",
    "- Put the WHY (the reasoning) in the node's rationale when the text gives it.",
    `KNOWN_SYMBOLS: ${JSON.stringify(knownSymbols.slice(0, 300))}`,
    `DOCUMENT (${JSON.stringify(file)}):`,
    text.slice(0, 24_000),
  ].join("\n");
}

function parseFragment(
  raw: string,
): { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> } | null {
  const s = raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const j = JSON.parse(s.slice(start, end + 1)) as { nodes?: unknown; edges?: unknown };
    if (!Array.isArray(j.nodes) || !Array.isArray(j.edges)) return null;
    return { nodes: j.nodes as Array<Record<string, unknown>>, edges: j.edges as Array<Record<string, unknown>> };
  } catch {
    return null;
  }
}

export interface SemanticResult extends Extraction {
  tokens: { input: number; output: number };
}

/** Semantic pass over one document; `symbolIds` maps exact code symbol names → node ids. */
export async function semanticExtract(
  root: string,
  file: string,
  text: string | null,
  llm: SemanticLLM,
  symbolIds: Map<string, string>,
  cache?: AstCache,
): Promise<SemanticResult> {
  const hash = fileHash(join(root, file));
  const key = `semantic:${file}`;
  const hit = cache?.get<SemanticResult>(key, hash);
  if (hit) return { ...hit, tokens: { input: 0, output: 0 } };
  const body = text ?? readFileSync(join(root, file), "utf8");
  const prompt = extractionPrompt(file, body, [...symbolIds.keys()]);
  const raw = await llm(prompt).catch(() => "");
  const frag = parseFragment(raw);
  const stem = fileStem(file);
  const docId = makeId(stem);
  const nodes: GNode[] = [];
  const edges: GEdge[] = [];
  const idMap = new Map<string, string>();
  for (const n of frag?.nodes ?? []) {
    const label = String(n.label ?? n.id ?? "").slice(0, 120);
    if (!label) continue;
    const id = makeId(stem, "concept", label);
    idMap.set(String(n.id ?? label), id);
    nodes.push({
      id,
      label,
      file_type: "concept",
      source_file: file,
      ...(n.rationale ? { rationale: String(n.rationale).slice(0, 1000) } : {}),
    });
    edges.push({
      source: docId,
      target: id,
      relation: "contains",
      confidence: "EXTRACTED",
      source_file: file,
      weight: 1,
    });
  }
  const resolve = (x: unknown) =>
    idMap.get(String(x)) ?? symbolIds.get(String(x)) ?? (String(x) === file ? docId : undefined);
  for (const e of frag?.edges ?? []) {
    const s = resolve(e.source);
    const t = resolve(e.target);
    if (!s || !t || s === t) continue;
    const c = (
      ["EXTRACTED", "INFERRED", "AMBIGUOUS"].includes(String(e.confidence)) ? e.confidence : "INFERRED"
    ) as Confidence;
    edges.push({
      source: s,
      target: t,
      relation: String(e.relation ?? "conceptually_related_to")
        .replace(/[^a-z_]/gi, "_")
        .toLowerCase()
        .slice(0, 40),
      confidence: c,
      source_file: file,
      weight: c === "AMBIGUOUS" ? 0.5 : 1,
      ...(typeof e.confidence_score === "number" ? { confidence_score: e.confidence_score } : {}),
    });
  }
  const res: SemanticResult = {
    nodes,
    edges,
    tokens: { input: Math.ceil(prompt.length / 4), output: Math.ceil(raw.length / 4) },
  };
  if (frag) cache?.put(key, hash, res);
  return res;
}
