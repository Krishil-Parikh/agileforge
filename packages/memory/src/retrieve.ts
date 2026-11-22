// Retrieval (TA §13.5, plan P7-13): graph first, then hybrid FTS5 + vector merged with reciprocal-rank fusion
// (top 8). Under `no_embeddings` the vector leg is replaced by an *expanded* BM25 query (graph symbol names plus
// identifier splitting) that gets the vector leg's budget, so keyword-only retrieval still finds code by meaning
// of its names.
import type { Hit, MemoryStore } from "./store.ts";

export interface Embedder {
  embed(texts: string[]): Promise<{ vectors: number[][] | null; model: string | null }>;
}

/** Graph lookups used for expansion; implemented by ingest's graph index (Graphify or tree-sitter fallback). */
export interface GraphHints {
  /** Symbol names relevant to the query (target symbols and their neighbours). */
  symbolsFor(query: string, limit: number): string[];
}

export const RRF_K = 60;

/** Reciprocal-rank fusion over ranked lists of chunk ids. */
export function rrf(lists: Hit[][], k = RRF_K): Hit[] {
  const score = new Map<string, { hit: Hit; s: number }>();
  for (const list of lists)
    list.forEach((h, rank) => {
      const cur = score.get(h.chunk.id) ?? { hit: h, s: 0 };
      cur.s += 1 / (k + rank + 1);
      score.set(h.chunk.id, cur);
    });
  return [...score.values()].sort((a, b) => b.s - a.s).map(({ hit, s }) => ({ chunk: hit.chunk, score: s }));
}

const STOP = new Set(
  "the a an and or of to in on for with is are be by it this that from as at how what why when where which do does use using into".split(
    " ",
  ),
);

/** `parseOrderItems` → parse, order, items; `user_id` → user, id. Keeps the original token too. */
export function splitIdentifier(tok: string): string[] {
  const parts = tok
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_\-./:]+/)
    .map((p) => p.toLowerCase())
    .filter((p) => p.length > 1);
  return [...new Set([tok, ...parts])];
}

export function queryTerms(query: string): string[] {
  const toks = query.match(/[A-Za-z_][A-Za-z0-9_.\-/]*|\d{3,}/g) ?? [];
  return toks.filter((t) => !STOP.has(t.toLowerCase()));
}

export function expandQuery(query: string, graph?: GraphHints): string[] {
  const base = queryTerms(query);
  const symbols = graph?.symbolsFor(query, 12) ?? [];
  return [...new Set([...base, ...base.flatMap(splitIdentifier), ...symbols, ...symbols.flatMap(splitIdentifier)])];
}

export interface RetrieveOptions {
  k?: number;
  embedder?: Embedder;
  graph?: GraphHints;
}

export interface RetrieveResult {
  hits: Hit[];
  mode: "hybrid" | "keyword";
  embedModel: string | null;
}

export async function retrieve(store: MemoryStore, query: string, opts: RetrieveOptions = {}): Promise<RetrieveResult> {
  const k = opts.k ?? 8;
  const pool = k * 4;
  const exact = store.searchFts(queryTerms(query), pool);
  let vec: Hit[] | null = null;
  let model: string | null = null;
  if (opts.embedder) {
    try {
      const r = await opts.embedder.embed([query]);
      if (r.vectors?.[0] && r.model) {
        model = r.model;
        // Only use vectors from the active model; if the re-embed job hasn't covered anything yet, fall back.
        if (store.vectorCount(r.model) > 0) vec = store.searchVec(r.vectors[0], r.model, pool);
      }
    } catch {
      vec = null;
    }
  }
  if (vec) return { hits: rrf([exact, vec]).slice(0, k), mode: "hybrid", embedModel: model };
  const expanded = store.searchFts(expandQuery(query, opts.graph), pool);
  return { hits: rrf([exact, expanded]).slice(0, k), mode: "keyword", embedModel: null };
}
