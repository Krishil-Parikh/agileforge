// Port of the query side of graphify/serve.py: `_query_terms` (stopwords), `_compute_idf`, `_score_query`
// (exact 1000 / prefix 100 / substring 1 / source 0.5 / rationale 0.75 tiers, whole-query ×10 tier, squared term
// coverage, test/doc demotion 0.3), `_pick_seeds` (gap ratio 0.2, ≤3 + one per term), `_bfs` / `_dfs` (hubs above
// p99 degree, floor 50, are not expanded), `_subgraph_to_text` (NODE/EDGE lines, seeds first, ~3 chars/token
// budget), plus get_node / get_neighbors / get_community / shortest_path / graph_stats.
import type { GEdge, GNode, Graph } from "./graph.ts";

const STOP = new Set(
  "how what why when where which who whom whose does did is are was were be been being can could should would will shall may might must has have had the and but not for from with without into onto off that this these those there here its their them they about any all some work works working get gets got getting".split(
    " ",
  ),
);
const DEMOTE = 0.3;
const TEST_WORDS = new Set(["test", "tests", "testing", "testcase", "unittest"]);
const DOC_WORDS = new Set(["doc", "docs", "documentation", "readme"]);
const DOC_SUFFIXES = [".md", ".rst", ".txt", ".yml", ".yaml", ".toml", ".cfg", ".ini", ".json"];
const DOC_DIRS = new Set(["doc", "docs", "example", "examples"]);

const tokens = (s: string) =>
  (
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .match(/[\p{L}\p{N}_]+/gu) ?? []
  ).filter((t) => t.length > 1 || /\d/.test(t));

export function queryTerms(q: string): string[] {
  const t = tokens(q);
  const content = t.filter((x) => !STOP.has(x));
  return content.length ? content : t;
}

const normLabel = (n: GNode) => n.norm_label ?? n.label.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

const idfCache = new WeakMap<Graph, Map<string, number>>();
function idf(G: Graph, terms: string[]): Map<string, number> {
  let c = idfCache.get(G);
  if (!c) {
    c = new Map();
    idfCache.set(G, c);
  }
  const N = G.nodeCount || 1;
  for (const t of terms) {
    if (c.has(t)) continue;
    let df = 0;
    for (const n of G.nodes.values()) if (normLabel(n).includes(t)) df++;
    c.set(t, Math.log(1 + N / (1 + df)));
  }
  return c;
}

function pathWeight(terms: string[], demoteDocs = true) {
  const words = new Set(terms);
  const keepTests = [...words].some((w) => TEST_WORDS.has(w));
  const keepDocs = !demoteDocs || [...words].some((w) => DOC_WORDS.has(w));
  return (n: GNode) => {
    const p = (n.source_file ?? "").replace(/\\/g, "/").toLowerCase();
    const parts = p.split("/");
    const f = parts.at(-1) ?? "";
    if (
      !keepTests &&
      (/(^|\/)(tests?|__tests__|spec)\//.test(p) ||
        /\.(test|spec)\.\w+$|^test_|_test\.\w+$/.test(f) ||
        f === "conftest.py")
    )
      return DEMOTE;
    if (
      !keepDocs &&
      (!p ||
        n.file_type === "document" ||
        n.file_type === "paper" ||
        DOC_SUFFIXES.some((s) => f.endsWith(s)) ||
        parts.slice(0, -1).some((x) => DOC_DIRS.has(x)))
    )
      return DEMOTE;
    return 1;
  };
}

export interface Scored {
  ranked: Array<[number, string]>;
  bestByTerm: Map<string, string>;
}

export function scoreQuery(G: Graph, terms: string[], opts: { demoteDocs?: boolean } = {}): Scored {
  const norm = [...new Set(terms.flatMap(tokens))];
  const w = idf(G, norm);
  const joined = norm.join(" ");
  const joinedW = Math.max(1, ...norm.map((t) => w.get(t) ?? 1));
  const pw = pathWeight(norm, opts.demoteDocs ?? true);
  const ranked: Array<[number, string]> = [];
  const best = new Map<string, { key: [number, number, number, string]; id: string }>();
  for (const [id, n] of G.nodes) {
    const nl = normLabel(n);
    const bare = nl.replace(/\(\)$/, "");
    const lt = tokens(n.label).join(" ");
    const src = (n.source_file ?? "").toLowerCase();
    const rat = (n.rationale ?? (n.file_type === "rationale" ? n.label : "")).toLowerCase();
    const weight = pw(n);
    let score = 0;
    if (joined) {
      if ([nl, bare, lt, id.toLowerCase()].includes(joined)) score += 1000 * 10 * joinedW;
      else if (nl.startsWith(joined) || bare.startsWith(joined) || lt.startsWith(joined)) score += 100 * 10 * joinedW;
      else {
        const tail = nl.split(/\.{1,}|::|\/|\\|:|@/);
        if (tail.length > 1 && tail.length - 1 <= 4 && tokens(tail.at(-1)!).join(" ") === joined)
          score += (500 * joinedW) / (tail.length - 1);
      }
    }
    let matched = 0;
    let tiered = 0;
    for (const t of norm) {
      const wt = w.get(t) ?? 1;
      let tier = 0;
      let single = 0;
      if (t === nl || t === bare) {
        tier = 1000 * wt;
        matched++;
      } else if (nl.startsWith(t) || bare.startsWith(t)) {
        tier = 100 * wt;
        matched++;
      } else if (nl.includes(t)) {
        score += 1 * wt;
        single += 1 * wt;
        matched++;
      }
      if (src.includes(t)) {
        score += 0.5 * wt;
        single += 0.5 * wt;
      }
      if (rat && rat.includes(t)) {
        score += 0.75 * wt;
        single += 0.75 * wt;
      }
      tiered += tier;
      single += tier;
      if (single > 0) {
        const key: [number, number, number, string] = [-(single * weight), -G.degree(id), n.label.length, id];
        const cur = best.get(t);
        const less = (a: typeof key, b: typeof key) =>
          a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || (a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0);
        if (!cur || less(key, cur.key) < 0) best.set(t, { key, id });
      }
    }
    const coverage = norm.length ? (matched / norm.length) ** 2 : 1;
    score += tiered * coverage;
    score *= weight;
    if (score > 0) ranked.push([score, id]);
  }
  ranked.sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : 1));
  return { ranked, bestByTerm: new Map([...best].map(([t, v]) => [t, v.id])) };
}

export function pickSeeds(s: Scored, maxK = 3, gap = 0.2): string[] {
  const top = s.ranked[0]?.[0] ?? 0;
  const seeds: string[] = [];
  for (const [sc, id] of s.ranked) {
    if (seeds.length >= maxK || sc < top * gap) break;
    seeds.push(id);
  }
  for (const id of s.bestByTerm.values()) if (!seeds.includes(id)) seeds.push(id);
  return seeds;
}

function hubThreshold(G: Graph): number {
  const d = [...G.nodes.keys()].map((n) => G.degree(n)).sort((a, b) => a - b);
  return d.length ? Math.max(50, d[Math.floor(d.length * 0.99)] ?? 50) : 50;
}

export function bfs(G: Graph, seeds: string[], depth: number): { nodes: Set<string>; edges: Array<[string, string]> } {
  const hub = hubThreshold(G);
  const seedSet = new Set(seeds);
  const visited = new Set(seeds);
  let frontier = [...new Set(seeds)];
  const edges: Array<[string, string]> = [];
  for (let i = 0; i < depth; i++) {
    const next: string[] = [];
    for (const n of frontier) {
      if (!seedSet.has(n) && G.degree(n) >= hub) continue;
      for (const nb of G.neighbors(n))
        if (!visited.has(nb) && !next.includes(nb)) {
          next.push(nb);
          edges.push([n, nb]);
        }
    }
    for (const n of next) visited.add(n);
    frontier = next;
  }
  completeInduced(G, visited, edges);
  return { nodes: visited, edges };
}

export function dfs(G: Graph, seeds: string[], depth: number): { nodes: Set<string>; edges: Array<[string, string]> } {
  const hub = hubThreshold(G);
  const seedSet = new Set(seeds);
  const visited = new Set<string>();
  const edges: Array<[string, string]> = [];
  const stack: Array<[string, number]> = [...seeds].reverse().map((s) => [s, 0]);
  while (stack.length) {
    const [n, d] = stack.pop()!;
    if (visited.has(n) || d > depth) continue;
    visited.add(n);
    if (!seedSet.has(n) && G.degree(n) >= hub) continue;
    for (const nb of G.neighbors(n))
      if (!visited.has(nb)) {
        stack.push([nb, d + 1]);
        edges.push([n, nb]);
      }
  }
  completeInduced(G, visited, edges);
  return { nodes: visited, edges };
}

function completeInduced(G: Graph, nodes: Set<string>, edges: Array<[string, string]>) {
  const have = new Set(edges.map(([a, b]) => (a < b ? `${a}|${b}` : `${b}|${a}`)));
  for (const a of nodes)
    for (const b of G.neighbors(a)) {
      if (!nodes.has(b) || a > b) continue;
      const k = `${a}|${b}`;
      if (!have.has(k)) {
        have.add(k);
        edges.push([a, b]);
      }
    }
}

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f\u001b]/g, " ").slice(0, 300);

export function subgraphToText(
  G: Graph,
  nodes: Set<string>,
  edges: Array<[string, string]>,
  budget = 2000,
  seeds: string[] = [],
  scores?: Map<string, number>,
): string {
  const charBudget = budget * 3;
  const seedHits = seeds.filter((s) => nodes.has(s));
  const dist = new Map(seedHits.map((s) => [s, 0]));
  let frontier = seedHits;
  for (let hop = 1; frontier.length; hop++) {
    const nx: string[] = [];
    for (const n of frontier)
      for (const nb of G.neighbors(n))
        if (nodes.has(nb) && !dist.has(nb)) {
          dist.set(nb, hop);
          nx.push(nb);
        }
    frontier = nx;
  }
  const order = (n: string) => [-(scores?.get(n) ?? 0), dist.get(n) ?? 1 << 30, -G.degree(n), n] as const;
  const cmp = (a: string, b: string) => {
    const x = order(a);
    const y = order(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (x[3] < y[3] ? -1 : 1);
  };
  const ordered = [...seedHits, ...[...nodes].filter((n) => !seedHits.includes(n)).sort(cmp)];
  const lines: string[] = [];
  for (const id of ordered) {
    const d = G.nodes.get(id)!;
    lines.push(
      `NODE ${clean(d.label)} [src=${clean(d.source_file ?? "")} loc=${clean(d.source_location ?? "")} community=${clean(String(d.community_name ?? d.community ?? ""))}]`,
    );
  }
  for (const [u, v] of edges)
    for (const e of G.edgesBetween(u, v))
      lines.push(
        `EDGE ${clean(G.nodes.get(e.source)!.label)} --${e.relation} [${e.confidence}]--> ${clean(G.nodes.get(e.target)!.label)}${e.source_location ? ` at=${clean(e.source_file ?? "")}:${e.source_location}` : ""}`,
      );
  let out = lines.join("\n");
  if (out.length > charBudget) {
    let cut = out.slice(0, charBudget).lastIndexOf("\n");
    if (cut <= 0) cut = charBudget;
    const seedEnd = lines.slice(0, seedHits.length).reduce((s, l) => s + l.length + 1, 0) - 1;
    cut = Math.max(cut, Math.min(seedEnd, out.length));
    out = `${out.slice(0, cut)}\n... (truncated to ~${budget} token budget)`;
  }
  return out;
}

export interface QueryOptions {
  mode?: "bfs" | "dfs";
  depth?: number;
  tokenBudget?: number;
  demoteDocs?: boolean;
}

/** query_graph: natural-language question → seeded traversal → budgeted text context. */
export function queryGraph(G: Graph, question: string, o: QueryOptions = {}): string {
  const terms = queryTerms(question);
  if (!terms.length) return "No searchable terms in the question.";
  const s = scoreQuery(G, terms, { demoteDocs: o.demoteDocs ?? true });
  if (!s.ranked.length) return `No nodes match: ${terms.join(", ")}`;
  const seeds = pickSeeds(s);
  const depth = Math.min(6, Math.max(1, o.depth ?? 3));
  const sub = (o.mode ?? "bfs") === "dfs" ? dfs(G, seeds, depth) : bfs(G, seeds, depth);
  return subgraphToText(
    G,
    sub.nodes,
    sub.edges,
    o.tokenBudget ?? 2000,
    seeds,
    new Map(s.ranked.map(([sc, id]) => [id, sc])),
  );
}

/** _find_node: exact id, exact label (case-insensitive, with/without "()"), then best scored match. */
export function findNode(G: Graph, label: string): string[] {
  if (G.hasNode(label)) return [label];
  const l = label.toLowerCase().replace(/\(\)$/, "");
  const exact = [...G.nodes.values()]
    .filter((n) => normLabel(n).replace(/^\./, "").replace(/\(\)$/, "") === l)
    .map((n) => n.id);
  if (exact.length) return exact.sort((a, b) => G.degree(b) - G.degree(a));
  const s = scoreQuery(G, queryTerms(label), { demoteDocs: false });
  return s.ranked.slice(0, 5).map(([, id]) => id);
}

export function getNode(G: Graph, label: string): string {
  const ids = findNode(G, label);
  if (!ids.length) return `No node matches "${label}".`;
  const n = G.nodes.get(ids[0]!)!;
  const lines = [
    `Node: ${n.label}`,
    `  id: ${n.id}`,
    `  type: ${n.type ?? n.file_type}`,
    `  source: ${n.source_file}${n.source_location ? `:${n.source_location}` : ""}`,
    `  community: ${n.community_name ?? n.community ?? ""}`,
    `  degree: ${G.degree(n.id)}`,
  ];
  if (n.rationale) lines.push(`  rationale: ${n.rationale.slice(0, 600)}`);
  if (ids.length > 1)
    lines.push(
      `  (also matched: ${ids
        .slice(1)
        .map((i) => G.nodes.get(i)!.label)
        .join(", ")})`,
    );
  return lines.join("\n");
}

export function getNeighbors(G: Graph, label: string, relation?: string, budget = 2000): string {
  const id = findNode(G, label)[0];
  if (!id) return `No node matches "${label}".`;
  const lines = [`Neighbors of ${G.nodes.get(id)!.label}:`];
  for (const e of G.edgesOf(id)) {
    if (relation && e.relation !== relation) continue;
    const out = e.source === id;
    const other = G.nodes.get(out ? e.target : e.source)!;
    lines.push(
      `  ${out ? "→" : "←"} ${e.relation} [${e.confidence}] ${other.label} (${other.source_file}${other.source_location ? `:${other.source_location}` : ""})`,
    );
  }
  const s = lines.join("\n");
  return s.length > budget * 3 ? `${s.slice(0, budget * 3)}\n...` : s;
}

export function getCommunity(G: Graph, communities: Map<number, string[]>, cid: number, budget = 2000): string {
  const ns = communities.get(cid);
  if (!ns) return `No community ${cid}.`;
  const s = [
    `Community ${cid} (${ns.length} nodes):`,
    ...ns.map((n) => `  ${G.nodes.get(n)?.label} (${G.nodes.get(n)?.source_file})`),
  ].join("\n");
  return s.length > budget * 3 ? `${s.slice(0, budget * 3)}\n...` : s;
}

/** shortest_path: follows stored direction by default; path confidence = weakest hop. */
export function shortestPath(
  G: Graph,
  from: string,
  to: string,
  maxHops = 8,
  undirected = false,
): { path: Array<{ id: string; label: string; via?: GEdge }>; confidence: string } | null {
  const s = findNode(G, from)[0];
  const t = findNode(G, to)[0];
  if (!s || !t) return null;
  const prev = new Map<string, { from: string; e: GEdge } | null>([[s, null]]);
  let frontier = [s];
  for (let d = 0; d < maxHops && frontier.length && !prev.has(t); d++) {
    const nx: string[] = [];
    for (const u of frontier)
      for (const e of G.edgesOf(u)) {
        if (!undirected && e.source !== u) continue;
        const v = e.source === u ? e.target : e.source;
        if (prev.has(v)) continue;
        prev.set(v, { from: u, e });
        nx.push(v);
      }
    frontier = nx;
  }
  if (!prev.has(t)) return undirected ? null : shortestPath(G, from, to, maxHops, true);
  const path: Array<{ id: string; label: string; via?: GEdge }> = [];
  for (let cur: string | undefined = t; cur; ) {
    const p = prev.get(cur);
    path.unshift({ id: cur, label: G.nodes.get(cur)!.label, ...(p ? { via: p.e } : {}) });
    cur = p?.from;
  }
  const rank = { EXTRACTED: 0, INFERRED: 1, AMBIGUOUS: 2 } as const;
  const weakest = path.reduce(
    (w, p) => (p.via && rank[p.via.confidence] > rank[w as keyof typeof rank] ? p.via.confidence : w),
    "EXTRACTED" as string,
  );
  return { path, confidence: weakest };
}

export function graphStats(G: Graph, communities: Map<number, string[]>): string {
  const es = [...G.edges()];
  const c = (x: string) => es.filter((e) => e.confidence === x).length;
  return `Nodes: ${G.nodeCount}\nEdges: ${G.edgeCount}\nCommunities: ${communities.size}\nEXTRACTED: ${c("EXTRACTED")} · INFERRED: ${c("INFERRED")} · AMBIGUOUS: ${c("AMBIGUOUS")}`;
}
