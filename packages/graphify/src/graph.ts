// The in-memory graph (stands in for the networkx graph Graphify builds). Undirected for analysis, like
// Graphify's `nx.Graph`, but every edge keeps its true direction in `_src`/`_tgt` and a pair may carry several
// relations (Graphify's `edge_datas`).

export type Confidence = "EXTRACTED" | "INFERRED" | "AMBIGUOUS";

export interface GNode {
  id: string;
  label: string;
  file_type: string; // code | document | paper | image | rationale | concept | ...
  source_file: string;
  source_location?: string;
  type?: string; // file | class | function | method | interface | ... (extractor detail)
  community?: number;
  community_name?: string;
  rationale?: string;
  metadata?: Record<string, unknown>;
  norm_label?: string;
}

export interface GEdge {
  source: string;
  target: string;
  relation: string;
  confidence: Confidence;
  source_file?: string;
  source_location?: string;
  weight?: number;
  confidence_score?: number;
  deferred?: boolean;
  type_only?: boolean;
}

export interface Extraction {
  nodes: GNode[];
  edges: GEdge[];
  hyperedges?: Array<{
    id: string;
    label: string;
    nodes: string[];
    confidence?: Confidence;
    confidence_score?: number;
  }>;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

export class Graph {
  readonly nodes = new Map<string, GNode>();
  /** pair key → edges (each keeps its own direction). */
  private pairs = new Map<string, GEdge[]>();
  private adj = new Map<string, Set<string>>();
  hyperedges: NonNullable<Extraction["hyperedges"]> = [];

  addNode(n: GNode): void {
    const cur = this.nodes.get(n.id);
    this.nodes.set(n.id, cur ? { ...cur, ...n } : n);
    if (!this.adj.has(n.id)) this.adj.set(n.id, new Set());
  }

  /** Adds an edge between existing nodes; an identical (pair, relation, direction) edge is merged. */
  addEdge(e: GEdge): boolean {
    if (!this.nodes.has(e.source) || !this.nodes.has(e.target)) return false;
    const k = pairKey(e.source, e.target);
    const list = this.pairs.get(k) ?? [];
    const dup = list.find((x) => x.relation === e.relation && x.source === e.source && x.target === e.target);
    if (dup) {
      // Keep the strongest confidence (EXTRACTED > INFERRED > AMBIGUOUS).
      const rank = { EXTRACTED: 0, INFERRED: 1, AMBIGUOUS: 2 };
      if (rank[e.confidence] < rank[dup.confidence]) dup.confidence = e.confidence;
      return false;
    }
    list.push(e);
    this.pairs.set(k, list);
    this.adj.get(e.source)!.add(e.target);
    this.adj.get(e.target)!.add(e.source);
    return true;
  }

  hasNode(id: string): boolean {
    return this.nodes.has(id);
  }

  neighbors(id: string): string[] {
    return [...(this.adj.get(id) ?? [])];
  }

  /** Degree counts every edge (relation) incident to the node; a self-loop counts twice (networkx). */
  degree(id: string): number {
    let d = 0;
    for (const nb of this.adj.get(id) ?? []) {
      const n = this.pairs.get(pairKey(id, nb))?.length ?? 0;
      d += nb === id ? 2 * n : n;
    }
    return d;
  }

  edgesBetween(a: string, b: string): GEdge[] {
    return this.pairs.get(pairKey(a, b)) ?? [];
  }

  *edges(): Generator<GEdge> {
    for (const list of this.pairs.values()) yield* list;
  }

  edgesOf(id: string): GEdge[] {
    return this.neighbors(id).flatMap((nb) => this.edgesBetween(id, nb));
  }

  get nodeCount(): number {
    return this.nodes.size;
  }

  get edgeCount(): number {
    let n = 0;
    for (const l of this.pairs.values()) n += l.length;
    return n;
  }

  /** Weighted simple-graph view for clustering: pair → summed weight (AMBIGUOUS scaled). */
  weighted(ambiguousScale = 0.5, only?: Set<string>): Map<string, Map<string, number>> {
    const w = new Map<string, Map<string, number>>();
    const ids = only ?? new Set(this.nodes.keys());
    for (const id of ids) w.set(id, new Map());
    for (const list of this.pairs.values()) {
      const e = list[0]!;
      const [a, b] = [e.source, e.target];
      if (!ids.has(a) || !ids.has(b)) continue;
      let sum = 0;
      for (const x of list) sum += (x.weight ?? 1) * (x.confidence === "AMBIGUOUS" ? ambiguousScale : 1);
      if (sum <= 0) continue;
      w.get(a)!.set(b, (w.get(a)!.get(b) ?? 0) + sum);
      if (a !== b) w.get(b)!.set(a, (w.get(b)!.get(a) ?? 0) + sum);
    }
    return w;
  }
}
