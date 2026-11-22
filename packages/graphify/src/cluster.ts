// Port of graphify/cluster.py. Graphify prefers Leiden (graspologic) and falls back to networkx Louvain with
// seed=42, threshold=1e-4, max_level=10; we port that Louvain (networkx/algorithms/community/louvain.py) so the
// grouping follows the same algorithm. Then, exactly as cluster.py does: isolates become singleton communities,
// optional hub exclusion with majority-vote reattachment, oversized communities (> 25% of nodes, min 10) are
// split by a second pass, low-cohesion communities (≥ 50 nodes, cohesion < 0.05) are re-split, and communities
// are re-indexed by size (ties by sorted member ids) so ids are stable run to run.
import type { Graph } from "./graph.ts";

type W = Map<string, Map<string, number>>;

/** Deterministic PRNG (mulberry32) standing in for networkx's seeded random.Random(42). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(xs: T[], r: () => number): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
  return xs;
}

/** Weighted degree; a self-loop counts twice (networkx). */
function wdeg(w: W, u: string): number {
  let d = 0;
  for (const [v, x] of w.get(u) ?? []) d += v === u ? 2 * x : x;
  return d;
}

function totalWeight(w: W): number {
  let m = 0;
  for (const [u, nb] of w) for (const [v, x] of nb) if (u <= v) m += x;
  return m;
}

/** networkx.community.modularity for an undirected weighted graph. */
export function modularity(w: W, parts: Array<Set<string>>, resolution = 1): number {
  const m = totalWeight(w);
  if (m === 0) return 0;
  const norm = 1 / (2 * m) ** 2;
  let q = 0;
  for (const c of parts) {
    let inner = 0;
    let degSum = 0;
    for (const u of c) {
      degSum += wdeg(w, u);
      for (const [v, x] of w.get(u) ?? []) if (c.has(v) && u <= v) inner += x;
    }
    q += inner / m - resolution * degSum * degSum * norm;
  }
  return q;
}

/** One Louvain level (networkx `_one_level`, undirected). */
function oneLevel(
  w: W,
  m: number,
  partition: Array<Set<string>>,
  members: Map<string, Set<string>>,
  resolution: number,
  r: () => number,
): { partition: Array<Set<string>>; inner: Array<Set<string>>; improvement: boolean } {
  const nodes = [...w.keys()];
  const node2com = new Map(nodes.map((u, i) => [u, i]));
  const inner = nodes.map((u) => new Set([u]));
  const degrees = new Map(nodes.map((u) => [u, wdeg(w, u)]));
  const Stot = nodes.map((u) => degrees.get(u)!);
  const order = shuffle([...nodes], r);
  let improvement = false;
  let moves = 1;
  while (moves > 0) {
    moves = 0;
    for (const u of order) {
      let bestMod = 0;
      let bestCom = node2com.get(u)!;
      const w2c = new Map<number, number>();
      for (const [v, x] of w.get(u)!) if (v !== u) w2c.set(node2com.get(v)!, (w2c.get(node2com.get(v)!) ?? 0) + x);
      const degree = degrees.get(u)!;
      Stot[bestCom]! -= degree;
      const removeCost = -(w2c.get(bestCom) ?? 0) / m + (resolution * (Stot[bestCom]! * degree)) / (2 * m * m);
      for (const [com, wt] of w2c) {
        const gain = removeCost + wt / m - (resolution * (Stot[com]! * degree)) / (2 * m * m);
        if (gain > bestMod) {
          bestMod = gain;
          bestCom = com;
        }
      }
      Stot[bestCom]! += degree;
      const cur = node2com.get(u)!;
      if (bestCom !== cur) {
        const com = members.get(u) ?? new Set([u]);
        for (const x of com) partition[cur]!.delete(x);
        inner[cur]!.delete(u);
        for (const x of com) partition[bestCom]!.add(x);
        inner[bestCom]!.add(u);
        improvement = true;
        moves++;
        node2com.set(u, bestCom);
      }
    }
  }
  return { partition: partition.filter((s) => s.size), inner: inner.filter((s) => s.size), improvement };
}

/** networkx `_gen_graph`: collapse each community into one node, summing edge weights (incl. self-loops). */
function genGraph(
  w: W,
  inner: Array<Set<string>>,
  members: Map<string, Set<string>>,
): { w: W; members: Map<string, Set<string>> } {
  const node2com = new Map<string, number>();
  inner.forEach((part, i) => {
    for (const u of part) node2com.set(u, i);
  });
  const out: W = new Map();
  const mem = new Map<string, Set<string>>();
  inner.forEach((part, i) => {
    const k = String(i);
    out.set(k, new Map());
    const all = new Set<string>();
    for (const u of part) for (const x of members.get(u) ?? [u]) all.add(x);
    mem.set(k, all);
  });
  for (const [u, nb] of w)
    for (const [v, x] of nb) {
      if (u > v) continue;
      const a = String(node2com.get(u));
      const b = String(node2com.get(v));
      out.get(a)!.set(b, (out.get(a)!.get(b) ?? 0) + x);
      if (a !== b) out.get(b)!.set(a, (out.get(b)!.get(a) ?? 0) + x);
    }
  return { w: out, members: mem };
}

/** networkx.community.louvain_communities(G, seed=42, threshold=1e-4, resolution, max_level=10). */
export function louvain(
  w: W,
  opts: { resolution?: number; threshold?: number; seed?: number; maxLevel?: number } = {},
): string[][] {
  const resolution = opts.resolution ?? 1;
  const threshold = opts.threshold ?? 1e-4;
  const r = rng(opts.seed ?? 42);
  const nodes = [...w.keys()];
  let partition = nodes.map((u) => new Set([u]));
  const m = totalWeight(w);
  if (m === 0) return partition.map((s) => [...s]);
  // Mirrors networkx louvain_partitions: yield after every level; stop when the modularity gain is ≤ threshold,
  // when a level makes no move, or after max_level yields (louvain_communities keeps the last one).
  let mod = modularity(w, partition, resolution);
  let graph = w;
  let members = new Map(nodes.map((u) => [u, new Set([u])]));
  let level = oneLevel(graph, m, partition, members, resolution, r);
  partition = level.partition;
  let result = partition;
  for (let yielded = 0; ; ) {
    result = partition.map((s) => new Set(s));
    if (++yielded >= (opts.maxLevel ?? 10)) break;
    const newMod = modularity(graph, level.inner, resolution);
    if (newMod - mod <= threshold) break;
    mod = newMod;
    const g = genGraph(graph, level.inner, members);
    graph = g.w;
    members = g.members;
    level = oneLevel(graph, m, partition, members, resolution, r);
    partition = level.partition;
    if (!level.improvement) break;
  }
  return result.map((s) => [...s].sort());
}

export const MAX_COMMUNITY_FRACTION = 0.25;
export const MIN_SPLIT_SIZE = 10;
export const COHESION_SPLIT_THRESHOLD = 0.05;
export const COHESION_SPLIT_MIN_SIZE = 50;

/** Ratio of actual intra-community edges (pairs, self-loops excluded) to the maximum possible. */
export function cohesionScore(G: Graph, nodes: string[]): number {
  const n = nodes.length;
  if (n <= 1) return 1;
  const set = new Set(nodes);
  let actual = 0;
  for (const u of nodes)
    for (const v of G.neighbors(u)) if (v !== u && set.has(v) && u < v) actual += G.edgesBetween(u, v).length;
  const possible = (n * (n - 1)) / 2;
  return possible > 0 ? Math.round((actual / possible) * 1000) / 1000 : 0;
}

export function scoreAll(G: Graph, communities: Map<number, string[]>): Map<number, number> {
  return new Map([...communities].map(([cid, nodes]) => [cid, cohesionScore(G, nodes)]));
}

function splitCommunity(G: Graph, nodes: string[], ambiguousScale: number): string[][] {
  const w = G.weighted(ambiguousScale, new Set(nodes));
  let edges = 0;
  for (const nb of w.values()) edges += nb.size;
  if (!edges) return nodes.map((n) => [n]).sort();
  const parts = louvain(w);
  return parts.length <= 1 ? [[...nodes].sort()] : parts;
}

export interface ClusterOptions {
  resolution?: number;
  excludeHubsPercentile?: number;
  ambiguousScale?: number;
}

/** cluster(G) → {community_id: [node_ids]}; 0 = largest. */
export function cluster(G: Graph, opts: ClusterOptions = {}): Map<number, string[]> {
  const ambiguousScale = opts.ambiguousScale ?? Number(process.env.GRAPHIFY_AMBIGUOUS_SCALE ?? 0.5);
  const all = [...G.nodes.keys()].sort();
  if (!all.length) return new Map();
  if (!G.edgeCount) return new Map(all.map((n, i) => [i, [n]]));
  let hubs = new Set<string>();
  if (opts.excludeHubsPercentile !== undefined) {
    const degs = all.map((n) => G.degree(n)).sort((a, b) => a - b);
    const t = degs[Math.max(0, Math.floor((degs.length * opts.excludeHubsPercentile) / 100) - 1)]!;
    hubs = new Set(all.filter((n) => G.degree(n) > t));
  }
  const isolates = all.filter((n) => G.degree(n) === 0 && !hubs.has(n));
  let connected = all.filter((n) => G.degree(n) > 0 && !hubs.has(n));
  let stranded: string[] = [];
  if (hubs.size) {
    stranded = connected.filter((n) => {
      const nbs = G.neighbors(n).filter((x) => x !== n);
      return nbs.length && nbs.every((x) => hubs.has(x));
    });
    const s = new Set(stranded);
    connected = connected.filter((n) => !s.has(n));
  }
  const raw: string[][] = connected.length
    ? louvain(G.weighted(ambiguousScale, new Set(connected)), { resolution: opts.resolution ?? 1 })
    : [];
  for (const n of isolates) raw.push([n]);
  if (hubs.size) {
    const nc = new Map<string, number>();
    raw.forEach((c, i) => {
      for (const n of c) nc.set(n, i);
    });
    const vote = (n: string) => {
      const votes = new Map<number, number>();
      for (const nb of G.neighbors(n)) {
        if (nb === n) continue;
        const c = nc.get(nb);
        if (c !== undefined) votes.set(c, (votes.get(c) ?? 0) + 1);
      }
      return [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
    };
    for (const h of [...hubs].sort()) {
      const best = vote(h);
      if (best === undefined) {
        raw.push([h]);
        nc.set(h, raw.length - 1);
      } else {
        raw[best]!.push(h);
        nc.set(h, best);
      }
    }
    for (const n of stranded.sort()) {
      const best = vote(n)!;
      raw[best]!.push(n);
      nc.set(n, best);
    }
  }
  const maxSize = Math.max(MIN_SPLIT_SIZE, Math.floor(G.nodeCount * MAX_COMMUNITY_FRACTION));
  let final: string[][] = [];
  for (const c of raw) final.push(...(c.length > maxSize ? splitCommunity(G, c, ambiguousScale) : [c]));
  const second: string[][] = [];
  for (const c of final) {
    if (c.length >= COHESION_SPLIT_MIN_SIZE && cohesionScore(G, c) < COHESION_SPLIT_THRESHOLD) {
      const s = splitCommunity(G, c, ambiguousScale);
      second.push(...(s.length > 1 ? s : [c]));
    } else second.push(c);
  }
  final = second.map((c) => [...c].sort());
  final.sort((a, b) => b.length - a.length || (a.join("\u0000") < b.join("\u0000") ? -1 : 1));
  return new Map(final.map((c, i) => [i, c]));
}

/** label_communities_by_hub: name each community after its highest-degree member (ties by id). */
export function labelCommunitiesByHub(G: Graph, communities: Map<number, string[]>): Map<number, string> {
  const out = new Map<number, string>();
  for (const [cid, members] of communities) {
    const present = members.filter((n) => G.hasNode(n));
    if (!present.length) {
      out.set(cid, `Community ${cid}`);
      continue;
    }
    const hub = present.sort((a, b) => G.degree(b) - G.degree(a) || (a < b ? -1 : 1))[0]!;
    let name = (G.nodes.get(hub)!.label || hub).trim();
    if (name.endsWith("()")) name = name.slice(0, -2);
    out.set(cid, name || `Community ${cid}`);
  }
  return out;
}
