// Port of graphify/analyze.py: god nodes, surprising connections (cross-file composite surprise score, falling
// back to cross-community bridges), Brandes betweenness (sampled for large graphs), suggested questions
// (ambiguous edges, bridge nodes, inferred-heavy god nodes, isolated nodes, low-cohesion communities, interleaved
// by type), import cycles (file-level, type-only/deferred excluded), and graph_diff.
import { cohesionScore } from "./cluster.ts";
import { fileCategory, langFamily } from "./extract/languages.ts";
import type { GEdge, Graph } from "./graph.ts";

export const BUILTIN_NOISE_LABELS = new Set([
  "str",
  "int",
  "float",
  "bool",
  "bytes",
  "object",
  "True",
  "False",
  "Path",
  "Any",
  "Optional",
  "List",
  "Dict",
  "Set",
  "Tuple",
  "Union",
  "Callable",
  "Type",
  "Enum",
  "os",
  "sys",
  "re",
  "json",
  "typing",
  "String",
  "Int",
  "Double",
  "Bool",
  "Data",
  "URL",
  "Date",
  "Error",
  "Promise",
  "Array",
  "Object",
  "Map",
  "Record",
  "Partial",
]);

const base = (p: string) => p.replace(/\\/g, "/").split("/").pop() ?? p;

/** _is_file_node: file hubs (label = filename), method stubs (.m()), and degree≤1 function stubs. */
export function isFileNode(G: Graph, id: string): boolean {
  const n = G.nodes.get(id);
  if (!n?.label) return false;
  if (n.source_file && (n.label === base(n.source_file) || n.label === n.source_file)) return true;
  if (n.label.startsWith(".") && n.label.endsWith("()")) return true;
  if (n.label.endsWith("()") && G.degree(id) <= 1) return true;
  return false;
}

/** _is_concept_node: no source file, or one without an extension. */
export function isConceptNode(G: Graph, id: string): boolean {
  const src = G.nodes.get(id)?.source_file ?? "";
  return !src || !base(src).includes(".");
}

export function isContainsOnlyAstNode(G: Graph, id: string): boolean {
  const n = G.nodes.get(id);
  if (!n || n.file_type !== "code" || G.degree(id) !== 1) return false;
  const es = G.edgesOf(id);
  return es.length === 1 && es[0]!.relation === "contains";
}

export interface GodNode {
  id: string;
  label: string;
  degree: number;
}

export function godNodes(G: Graph, topN = 10, excludeHubsPercentile?: number): GodNode[] {
  const deg = [...G.nodes.keys()].map((id) => [id, G.degree(id)] as const);
  let threshold: number | undefined;
  if (excludeHubsPercentile !== undefined) {
    const s = deg.map((d) => d[1]).sort((a, b) => a - b);
    threshold = s[Math.max(0, Math.floor((s.length * excludeHubsPercentile) / 100) - 1)];
  }
  const out: GodNode[] = [];
  for (const [id, d] of deg.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) {
    if (threshold !== undefined && d > threshold) continue;
    const n = G.nodes.get(id)!;
    if (isFileNode(G, id) || isConceptNode(G, id) || n.file_type === "rationale") continue;
    if (BUILTIN_NOISE_LABELS.has(n.label)) continue;
    out.push({ id, label: n.label, degree: d });
    if (out.length >= topN) break;
  }
  return out;
}

export interface Surprise {
  source: string;
  target: string;
  source_files: [string, string];
  confidence: string;
  relation: string;
  why?: string;
  note?: string;
  confidence_score?: number;
}

const communityOf = (communities: Map<number, string[]>) => {
  const m = new Map<string, number>();
  for (const [cid, ns] of communities) for (const n of ns) m.set(n, cid);
  return m;
};

const topDir = (p: string) => {
  const s = p.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  return s.includes("/") ? s.split("/")[0]! : ".";
};

function surpriseScore(
  G: Graph,
  e: GEdge,
  nc: Map<string, number>,
  us: string,
  vs: string,
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];
  const conf = e.confidence;
  let bonus = { AMBIGUOUS: 3, INFERRED: 2, EXTRACTED: 1 }[conf] ?? 1;
  const cu =
    fileCategory(us) === "code"
      ? "code"
      : fileCategory(us) === "paper"
        ? "paper"
        : fileCategory(us) === "image"
          ? "image"
          : "doc";
  const cv =
    fileCategory(vs) === "code"
      ? "code"
      : fileCategory(vs) === "paper"
        ? "paper"
        : fileCategory(vs) === "image"
          ? "image"
          : "doc";
  const suppress =
    conf === "INFERRED" &&
    (e.relation === "calls" || e.relation === "uses") &&
    (langFamily(us) !== langFamily(vs) || (new Set([cu, cv]).size === 2 && [cu, cv].includes("doc")));
  if (suppress) bonus = 0;
  score += bonus;
  if (conf !== "EXTRACTED") reasons.push(`${conf.toLowerCase()} connection - not explicitly stated in source`);
  if (cu !== cv && !suppress) {
    score += 2;
    reasons.push(`crosses file types (${cu} ↔ ${cv})`);
  }
  if (topDir(us) !== topDir(vs) && !suppress) {
    score += 2;
    reasons.push("connects across different repos/directories");
  }
  const a = nc.get(e.source);
  const b = nc.get(e.target);
  if (a !== undefined && b !== undefined && a !== b && !suppress) {
    score += 1;
    reasons.push("bridges separate communities");
  }
  const du = G.degree(e.source);
  const dv = G.degree(e.target);
  if (Math.min(du, dv) <= 2 && Math.max(du, dv) >= 5) {
    score += 1;
    const per = G.nodes.get(du <= 2 ? e.source : e.target)!.label;
    const hub = G.nodes.get(du <= 2 ? e.target : e.source)!.label;
    reasons.push(`peripheral node \`${per}\` unexpectedly reaches hub \`${hub}\``);
  }
  return { score, reasons };
}

const STRUCTURAL = new Set(["imports", "imports_from", "contains", "method", "re_exports", "rationale_for"]);

export function surprisingConnections(G: Graph, communities: Map<number, string[]>, topN = 5): Surprise[] {
  const files = new Set([...G.nodes.values()].map((n) => n.source_file).filter(Boolean));
  const nc = communityOf(communities);
  if (files.size > 1) {
    const cands: Array<Surprise & { _s: number }> = [];
    for (const e of G.edges()) {
      if (STRUCTURAL.has(e.relation)) continue;
      if (
        isConceptNode(G, e.source) ||
        isConceptNode(G, e.target) ||
        isFileNode(G, e.source) ||
        isFileNode(G, e.target)
      )
        continue;
      const us = G.nodes.get(e.source)!.source_file;
      const vs = G.nodes.get(e.target)!.source_file;
      if (!us || !vs || us === vs) continue;
      const { score, reasons } = surpriseScore(G, e, nc, us, vs);
      cands.push({
        _s: score,
        source: G.nodes.get(e.source)!.label,
        target: G.nodes.get(e.target)!.label,
        source_files: [us, vs],
        confidence: e.confidence,
        relation: e.relation,
        why: reasons.join("; ") || "cross-file semantic connection",
        ...(e.confidence_score !== undefined ? { confidence_score: e.confidence_score } : {}),
      });
    }
    cands.sort((a, b) => b._s - a._s);
    if (cands.length) return cands.slice(0, topN).map(({ _s, ...s }) => s);
  }
  // Cross-community bridges, one per community pair, AMBIGUOUS → INFERRED → EXTRACTED.
  const out: Array<Surprise & { _pair: string }> = [];
  for (const e of G.edges()) {
    const a = nc.get(e.source);
    const b = nc.get(e.target);
    if (a === undefined || b === undefined || a === b || STRUCTURAL.has(e.relation)) continue;
    if (isFileNode(G, e.source) || isFileNode(G, e.target)) continue;
    out.push({
      source: G.nodes.get(e.source)!.label,
      target: G.nodes.get(e.target)!.label,
      source_files: [G.nodes.get(e.source)!.source_file, G.nodes.get(e.target)!.source_file],
      confidence: e.confidence,
      relation: e.relation,
      note: `Bridges community ${a} → community ${b}`,
      _pair: [a, b].sort((x, y) => x - y).join("-"),
    });
  }
  const order = { AMBIGUOUS: 0, INFERRED: 1, EXTRACTED: 2 } as Record<string, number>;
  out.sort((x, y) => (order[x.confidence] ?? 3) - (order[y.confidence] ?? 3));
  const seen = new Set<string>();
  const dedup: Surprise[] = [];
  for (const { _pair, ...s } of out) {
    if (seen.has(_pair)) continue;
    seen.add(_pair);
    dedup.push(s);
  }
  return dedup.slice(0, topN);
}

/** Brandes betweenness (unweighted, normalised like networkx); `k` sampled sources when set. */
export function betweenness(G: Graph, k?: number, seed = 42): Map<string, number> {
  const nodes = [...G.nodes.keys()].sort();
  const cb = new Map(nodes.map((n) => [n, 0]));
  let sources = nodes;
  if (k !== undefined && k < nodes.length) {
    let s = seed >>> 0;
    const r = () => {
      s = (Math.imul(s ^ (s >>> 15), 1 | s) + 0x6d2b79f5) >>> 0;
      return s / 4294967296;
    };
    sources = [...nodes].sort(() => r() - 0.5).slice(0, k);
  }
  for (const s of sources) {
    const stack: string[] = [];
    const pred = new Map<string, string[]>();
    const sigma = new Map<string, number>([[s, 1]]);
    const dist = new Map<string, number>([[s, 0]]);
    const q = [s];
    for (let i = 0; i < q.length; i++) {
      const v = q[i]!;
      stack.push(v);
      for (const w of G.neighbors(v)) {
        if (w === v) continue;
        if (!dist.has(w)) {
          dist.set(w, dist.get(v)! + 1);
          q.push(w);
        }
        if (dist.get(w) === dist.get(v)! + 1) {
          sigma.set(w, (sigma.get(w) ?? 0) + sigma.get(v)!);
          pred.set(w, [...(pred.get(w) ?? []), v]);
        }
      }
    }
    const delta = new Map<string, number>();
    while (stack.length) {
      const w = stack.pop()!;
      for (const v of pred.get(w) ?? [])
        delta.set(v, (delta.get(v) ?? 0) + (sigma.get(v)! / sigma.get(w)!) * (1 + (delta.get(w) ?? 0)));
      if (w !== s) cb.set(w, cb.get(w)! + (delta.get(w) ?? 0));
    }
  }
  const n = nodes.length;
  const scale = n > 2 ? 1 / ((n - 1) * (n - 2)) : 1;
  const sampleScale = k !== undefined && k < n ? n / k : 1;
  // undirected: each pair counted twice → *2 cancels the /2; networkx normalises by 2/((n-1)(n-2)) then halves.
  for (const [v, x] of cb) cb.set(v, x * scale * sampleScale);
  return cb;
}

export interface Question {
  type: string;
  question: string | null;
  why: string;
  low_confidence?: boolean;
}

export function suggestQuestions(
  G: Graph,
  communities: Map<number, string[]>,
  labels: Map<number, string>,
  topN = 7,
): Question[] {
  const qs: Question[] = [];
  const nc = communityOf(communities);
  for (const e of G.edges())
    if (e.confidence === "AMBIGUOUS")
      qs.push({
        type: "ambiguous_edge",
        question: `What is the exact relationship between \`${G.nodes.get(e.source)!.label}\` and \`${G.nodes.get(e.target)!.label}\`?`,
        why: `Edge tagged AMBIGUOUS (relation: ${e.relation}) - confidence is low.`,
        low_confidence: true,
      });
  if (G.edgeCount > 0) {
    const bc = betweenness(G, G.nodeCount > 1000 ? Math.min(100, G.nodeCount) : undefined);
    const bridges = [...bc]
      .filter(([n, s]) => s > 0 && !isFileNode(G, n) && !isConceptNode(G, n))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    for (const [id, s] of bridges) {
      const cid = nc.get(id);
      const others = new Set(
        G.neighbors(id)
          .map((n) => nc.get(n))
          .filter((c) => c !== undefined && c !== cid),
      );
      if (!others.size) continue;
      const lab = (c: number | undefined) => (c === undefined ? "unknown" : (labels.get(c) ?? `Community ${c}`));
      qs.push({
        type: "bridge_node",
        question: `Why does \`${G.nodes.get(id)!.label}\` connect \`${lab(cid)}\` to ${[...others].map((c) => `\`${lab(c)}\``).join(", ")}?`,
        why: `High betweenness centrality (${s.toFixed(3)}) - this node is a cross-community bridge.`,
      });
    }
  }
  const top = [...G.nodes.keys()]
    .filter((n) => !isFileNode(G, n))
    .sort((a, b) => G.degree(b) - G.degree(a))
    .slice(0, 5);
  for (const id of top) {
    const inf = G.edgesOf(id).filter((e) => e.confidence === "INFERRED");
    if (inf.length >= 2) {
      const other = (e: GEdge) => G.nodes.get(e.source === id ? e.target : e.source)!.label;
      const label = G.nodes.get(id)!.label;
      qs.push({
        type: "verify_inferred",
        question: `Are the ${inf.length} inferred relationships involving \`${label}\` (e.g. with \`${other(inf[0]!)}\` and \`${other(inf[1]!)}\`) actually correct?`,
        why: `\`${label}\` has ${inf.length} INFERRED edges - model-reasoned connections that need verification.`,
      });
    }
  }
  const isolated = [...G.nodes.keys()].filter(
    (n) =>
      G.degree(n) <= 1 &&
      !isFileNode(G, n) &&
      !isConceptNode(G, n) &&
      !isContainsOnlyAstNode(G, n) &&
      G.nodes.get(n)!.file_type !== "rationale",
  );
  if (isolated.length) {
    const semantic = [...G.nodes.values()].some((n) => ["document", "paper", "image"].includes(n.file_type));
    qs.push({
      type: "isolated_nodes",
      question: `What connects ${isolated
        .slice(0, 3)
        .map((n) => `\`${G.nodes.get(n)!.label}\``)
        .join(", ")} to the rest of the system?`,
      why: `${isolated.length} weakly-connected nodes found - ${semantic ? "possible documentation gaps or missing edges" : "possible missing edges"}.`,
    });
  }
  for (const [cid, nodes] of communities) {
    const s = cohesionScore(G, nodes);
    if (s < 0.15 && nodes.length >= 5)
      qs.push({
        type: "low_cohesion",
        question: `Should \`${labels.get(cid) ?? `Community ${cid}`}\` be split into smaller, more focused modules?`,
        why: `Cohesion score ${s} - nodes in this community are weakly interconnected.`,
      });
  }
  if (!qs.length)
    return [
      {
        type: "no_signal",
        question: null,
        why: "Not enough signal to generate questions. The corpus has no AMBIGUOUS edges, no bridge nodes, no INFERRED relationships, and all communities are tightly cohesive.",
      },
    ];
  const byType = new Map<string, Question[]>();
  for (const q of qs) byType.set(q.type, [...(byType.get(q.type) ?? []), q]);
  const out: Question[] = [];
  const lists = [...byType.values()];
  for (let i = 0; out.length < topN && lists.some((l) => l[i]); i++)
    for (const l of lists) if (l[i] && out.length < topN) out.push(l[i]!);
  return out;
}

export interface Cycle {
  cycle: string[];
  length: number;
  why: string;
}

/** File-level import cycles from imports_from / re_exports (type-only and deferred imports excluded). */
export function findImportCycles(G: Graph, maxLen = 5, topN = 20): Cycle[] {
  const adj = new Map<string, Set<string>>();
  for (const e of G.edges()) {
    if (e.relation !== "imports_from" && e.relation !== "re_exports") continue;
    if (e.deferred || e.type_only) continue;
    const a = G.nodes.get(e.source)?.source_file;
    const b = G.nodes.get(e.target)?.source_file;
    if (!a || !b || a === b) continue;
    adj.set(a, (adj.get(a) ?? new Set()).add(b));
  }
  const cycles: string[][] = [];
  for (const [u, vs] of adj) for (const v of vs) if (u < v && adj.get(v)?.has(u)) cycles.push([u, v]);
  const nodes = [...adj.keys()].sort();
  const dfs = (start: string, cur: string, path: string[], seen: Set<string>) => {
    if (cycles.length >= topN * 10) return;
    for (const nx of adj.get(cur) ?? []) {
      if (nx === start && path.length > 2) cycles.push([...path]);
      else if (!seen.has(nx) && nx > start && path.length < maxLen) {
        seen.add(nx);
        dfs(start, nx, [...path, nx], seen);
        seen.delete(nx);
      }
    }
  };
  for (const s of nodes) dfs(s, s, [s], new Set([s]));
  cycles.sort((a, b) => a.length - b.length);
  const seen = new Set<string>();
  const out: Cycle[] = [];
  for (const c of cycles) {
    const i = c.indexOf([...c].sort()[0]!);
    const norm = [...c.slice(i), ...c.slice(0, i)];
    const k = norm.join("\u0000");
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ cycle: norm, length: norm.length, why: "circular dependency" });
    if (out.length >= topN) break;
  }
  return out;
}

export interface GraphDiff {
  new_nodes: string[];
  removed_nodes: string[];
  new_edges: Array<{ source: string; target: string; relation: string }>;
  removed_edges: Array<{ source: string; target: string; relation: string }>;
  summary: string;
}

export function graphDiff(oldG: Graph, newG: Graph): GraphDiff {
  const key = (e: GEdge) => `${e.source}\u0000${e.relation}\u0000${e.target}`;
  const oe = new Map([...oldG.edges()].map((e) => [key(e), e]));
  const ne = new Map([...newG.edges()].map((e) => [key(e), e]));
  const d: GraphDiff = {
    new_nodes: [...newG.nodes.keys()].filter((n) => !oldG.hasNode(n)),
    removed_nodes: [...oldG.nodes.keys()].filter((n) => !newG.hasNode(n)),
    new_edges: [...ne]
      .filter(([k]) => !oe.has(k))
      .map(([, e]) => ({ source: e.source, target: e.target, relation: e.relation })),
    removed_edges: [...oe]
      .filter(([k]) => !ne.has(k))
      .map(([, e]) => ({ source: e.source, target: e.target, relation: e.relation })),
    summary: "",
  };
  d.summary = `${d.new_nodes.length} new nodes, ${d.removed_nodes.length} removed, ${d.new_edges.length} new edges, ${d.removed_edges.length} removed`;
  return d;
}
