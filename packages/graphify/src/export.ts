// Port of graphify/export.py `to_json` (networkx node-link format, `graph.schema_version`) and the loader
// serve.py uses. Nodes carry `community` / `community_name`; edges keep their true direction.
import { readFileSync, writeFileSync } from "node:fs";
import { type GEdge, type GNode, Graph } from "./graph.ts";

export const SCHEMA_VERSION = 1;

export interface GraphJson {
  directed: boolean;
  multigraph: boolean;
  graph: {
    schema_version: number;
    producer: string;
    built_at: string;
    built_at_commit?: string | null;
    hyperedges?: Graph["hyperedges"];
    community_labels?: Record<string, string>;
  };
  nodes: GNode[];
  links: GEdge[];
}

export function toJson(
  G: Graph,
  communities: Map<number, string[]>,
  labels: Map<number, string>,
  meta: { commit?: string | null } = {},
): GraphJson {
  const cid = new Map<string, number>();
  for (const [c, ns] of communities) for (const n of ns) cid.set(n, c);
  const nodes = [...G.nodes.values()]
    .map((n) => {
      const c = cid.get(n.id);
      const { norm_label: _nl, ...rest } = n;
      return {
        ...rest,
        ...(c !== undefined ? { community: c, community_name: labels.get(c) ?? `Community ${c}` } : {}),
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const links = [...G.edges()].sort((a, b) =>
    a.source + a.relation + a.target < b.source + b.relation + b.target ? -1 : 1,
  );
  return {
    directed: false,
    multigraph: true,
    graph: {
      schema_version: SCHEMA_VERSION,
      producer: "agileforge-graphify",
      built_at: new Date().toISOString(),
      ...(meta.commit !== undefined ? { built_at_commit: meta.commit } : {}),
      ...(G.hyperedges.length ? { hyperedges: G.hyperedges } : {}),
      community_labels: Object.fromEntries([...labels].map(([k, v]) => [String(k), v])),
    },
    nodes,
    links,
  };
}

export function writeJson(path: string, j: GraphJson): void {
  writeFileSync(path, JSON.stringify(j));
}

/** Load graph.json (ours or upstream Graphify's) back into a Graph + communities. */
export function loadGraph(path: string): {
  G: Graph;
  communities: Map<number, string[]>;
  labels: Map<number, string>;
  json: GraphJson;
} {
  const json = JSON.parse(readFileSync(path, "utf8")) as GraphJson & { edges?: GEdge[] };
  const G = new Graph();
  const communities = new Map<number, string[]>();
  const labels = new Map<number, string>();
  for (const n of json.nodes) {
    G.addNode({
      ...n,
      label: String(n.label ?? n.id),
      file_type: n.file_type ?? "code",
      source_file: n.source_file ?? "",
    });
    if (typeof n.community === "number") {
      communities.set(n.community, [...(communities.get(n.community) ?? []), n.id]);
      if (n.community_name) labels.set(n.community, n.community_name);
    }
  }
  for (const e of json.links ?? json.edges ?? [])
    G.addEdge({ ...e, confidence: e.confidence ?? "EXTRACTED", relation: e.relation ?? "related" });
  G.hyperedges = json.graph?.hyperedges ?? [];
  return { G, communities, labels, json };
}
