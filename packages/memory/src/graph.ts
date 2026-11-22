// Code graph queries over .team-memory/graph/graph.json (TA §12.4, plan P7-06). One model for both producers:
// node-link JSON from AgileForge's Graphify port (packages/graphify) or upstream Graphify ({nodes, links|edges}). Queries: find, neighbours, shortest path, and symbol hints for retrieval.
import { existsSync, readFileSync } from "node:fs";
import type { GraphHints } from "./retrieve.ts";

export interface GraphNode {
  id: string;
  label: string;
  kind: string; // file | function | class | method | interface | type | variable | module | concept ...
  file?: string;
  line?: number;
  community?: number | string;
}
export interface GraphEdge {
  source: string;
  target: string;
  relation: string; // contains | calls | imports | inherits | references ...
}
export interface GraphJson {
  producer: string;
  nodes: GraphNode[];
  links: GraphEdge[];
  [k: string]: unknown;
}

type RawNode = Record<string, unknown>;

function normaliseNode(n: RawNode): GraphNode {
  const loc = (n.source_location ?? n.line) as string | number | undefined;
  const line =
    typeof loc === "number" ? loc : typeof loc === "string" ? Number(/(\d+)/.exec(loc)?.[1]) || undefined : undefined;
  const file = (n.source_file ?? n.file) as string | undefined;
  return {
    id: String(n.id),
    label: String(n.label ?? n.name ?? n.id),
    kind: String(n.kind ?? n.type ?? n.file_type ?? "symbol"),
    ...(file ? { file: file.replace(/\\/g, "/") } : {}),
    ...(line ? { line } : {}),
    ...(n.community !== undefined ? { community: n.community as number | string } : {}),
  };
}

export function parseGraph(raw: unknown): GraphJson {
  const g = (raw ?? {}) as Record<string, unknown>;
  const nodes = ((g.nodes as RawNode[] | undefined) ?? []).map(normaliseNode);
  const edges = ((g.links ?? g.edges) as RawNode[] | undefined) ?? [];
  return {
    producer: String((g.graph as { producer?: string } | undefined)?.producer ?? g.producer ?? "graphify"),
    nodes,
    links: edges.map((e) => ({
      source: String(e.source),
      target: String(e.target),
      relation: String(e.relation ?? e.type ?? "related"),
    })),
  };
}

/** Graphify labels functions `name()` and methods `.name()`; lookups ignore that decoration (Graphify _find_node). */
export const bareName = (label: string) => label.replace(/^\./, "").replace(/\(\)$/, "");
const bareLabel = (label: string) => bareName(label).toLowerCase();

export class CodeGraph implements GraphHints {
  readonly nodes = new Map<string, GraphNode>();
  private out = new Map<string, GraphEdge[]>();
  private inc = new Map<string, GraphEdge[]>();
  private byLabel = new Map<string, string[]>();

  constructor(readonly json: GraphJson) {
    for (const n of json.nodes) {
      this.nodes.set(n.id, n);
      const k = bareLabel(n.label);
      this.byLabel.set(k, [...(this.byLabel.get(k) ?? []), n.id]);
    }
    for (const e of json.links) {
      if (!this.nodes.has(e.source) || !this.nodes.has(e.target)) continue;
      this.out.set(e.source, [...(this.out.get(e.source) ?? []), e]);
      this.inc.set(e.target, [...(this.inc.get(e.target) ?? []), e]);
    }
  }

  static load(path: string): CodeGraph | null {
    if (!existsSync(path)) return null;
    try {
      return new CodeGraph(parseGraph(JSON.parse(readFileSync(path, "utf8"))));
    } catch {
      return null;
    }
  }

  get size(): { nodes: number; edges: number; files: number; communities: number } {
    const files = [...this.nodes.values()].filter((n) => n.kind === "file").length;
    const communities = new Set([...this.nodes.values()].map((n) => n.community).filter((c) => c !== undefined)).size;
    return { nodes: this.nodes.size, edges: this.json.links.length, files, communities };
  }

  /** Exact label (case-insensitive) first, then id, then substring on label or file path. */
  find(query: string, limit = 10): GraphNode[] {
    const q = bareLabel(query.trim());
    if (!q) return [];
    const exact = (this.byLabel.get(q) ?? []).map((id) => this.nodes.get(id)!);
    if (exact.length) return exact.slice(0, limit);
    const byId = this.nodes.get(query);
    if (byId) return [byId];
    const sub: GraphNode[] = [];
    for (const n of this.nodes.values()) {
      if (n.label.toLowerCase().includes(q) || n.file?.toLowerCase().includes(q)) sub.push(n);
      if (sub.length >= limit * 4) break;
    }
    // Prefer symbols over files, shorter labels over longer.
    return sub
      .sort((a, b) => Number(a.kind === "file") - Number(b.kind === "file") || a.label.length - b.label.length)
      .slice(0, limit);
  }

  neighbours(
    id: string,
    depth = 1,
    limit = 40,
  ): Array<{ node: GraphNode; via: string; dir: "out" | "in"; depth: number }> {
    const seen = new Set([id]);
    const res: Array<{ node: GraphNode; via: string; dir: "out" | "in"; depth: number }> = [];
    let frontier = [id];
    for (let d = 1; d <= depth && res.length < limit; d++) {
      const next: string[] = [];
      for (const cur of frontier) {
        for (const [dir, edges] of [
          ["out", this.out.get(cur) ?? []],
          ["in", this.inc.get(cur) ?? []],
        ] as const) {
          for (const e of edges) {
            const other = dir === "out" ? e.target : e.source;
            if (seen.has(other)) continue;
            seen.add(other);
            next.push(other);
            res.push({ node: this.nodes.get(other)!, via: e.relation, dir, depth: d });
            if (res.length >= limit) return res;
          }
        }
      }
      frontier = next;
    }
    return res;
  }

  /** Undirected BFS shortest path; returns node ids with the relation used to reach each. */
  path(fromId: string, toId: string, maxDepth = 8): Array<{ node: GraphNode; relation: string | null }> | null {
    if (!this.nodes.has(fromId) || !this.nodes.has(toId)) return null;
    const prev = new Map<string, { from: string; rel: string } | null>([[fromId, null]]);
    let frontier = [fromId];
    for (let d = 0; d < maxDepth && frontier.length && !prev.has(toId); d++) {
      const next: string[] = [];
      for (const cur of frontier) {
        for (const e of [...(this.out.get(cur) ?? []), ...(this.inc.get(cur) ?? [])]) {
          const other = e.source === cur ? e.target : e.source;
          if (prev.has(other)) continue;
          prev.set(other, { from: cur, rel: e.relation });
          next.push(other);
        }
      }
      frontier = next;
    }
    if (!prev.has(toId)) return null;
    const out: Array<{ node: GraphNode; relation: string | null }> = [];
    for (let cur: string | undefined = toId; cur; ) {
      const p = prev.get(cur);
      out.unshift({ node: this.nodes.get(cur)!, relation: p?.rel ?? null });
      cur = p?.from;
    }
    return out;
  }

  /** GraphHints for keyword retrieval: symbols matching query terms plus their direct neighbours. */
  symbolsFor(query: string, limit: number): string[] {
    const terms = (query.match(/[A-Za-z_][A-Za-z0-9_]{2,}/g) ?? []).slice(0, 8);
    const out = new Set<string>();
    for (const t of terms) {
      for (const n of this.find(t, 3)) {
        if (n.kind !== "file") out.add(bareName(n.label));
        for (const nb of this.neighbours(n.id, 1, 6)) if (nb.node.kind !== "file") out.add(bareName(nb.node.label));
        if (out.size >= limit) return [...out].slice(0, limit);
      }
    }
    return [...out].slice(0, limit);
  }

  /** Compact text rendering of a node's neighbourhood for memory packs (graph-first, TA §13.5). */
  describe(id: string, depth = 1, limit = 20): string {
    const n = this.nodes.get(id);
    if (!n) return "";
    const head = `${n.label} (${n.kind}${n.file ? ` · ${n.file}${n.line ? `:${n.line}` : ""}` : ""})`;
    const lines = this.neighbours(id, depth, limit).map(
      (x) => `  ${x.dir === "out" ? "→" : "←"} ${x.via} ${x.node.label}${x.node.file ? ` (${x.node.file})` : ""}`,
    );
    return [head, ...lines].join("\n");
  }

  /** Graph-first section for a task: describe the best match for each target symbol / path. */
  contextFor(targets: string[], budgetNodes = 20): string {
    const parts: string[] = [];
    let used = 0;
    for (const t of targets) {
      const n = this.find(t, 1)[0];
      if (!n || used >= budgetNodes) continue;
      const per = Math.max(4, Math.floor(budgetNodes / Math.max(1, targets.length)));
      parts.push(this.describe(n.id, 1, per));
      used += per;
    }
    return parts.join("\n\n");
  }
}
