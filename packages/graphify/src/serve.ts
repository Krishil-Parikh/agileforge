// Port of graphify/serve.py `serve()`: an MCP stdio server over graph.json. Tools (same names/params as
// Graphify): query_graph, get_node, get_neighbors, get_community, god_nodes, graph_stats, shortest_path.
// Resources: graphify://report, graphify://stats, graphify://god-nodes, graphify://surprises,
// graphify://questions. The graph is hot-reloaded when graph.json changes (Graphify's watch behaviour).
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { godNodes, suggestQuestions, surprisingConnections } from "./analyze.ts";
import { loadGraph } from "./export.ts";
import { getCommunity, getNeighbors, getNode, graphStats, queryGraph, shortestPath } from "./query.ts";

export const TOOLS = [
  {
    name: "query_graph",
    description: "Search the knowledge graph using BFS or DFS. Returns relevant nodes and edges as text context.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "Natural language question or keyword search" },
        mode: {
          type: "string",
          enum: ["bfs", "dfs"],
          default: "bfs",
          description: "bfs=broad context, dfs=trace a specific path",
        },
        depth: { type: "integer", default: 3, description: "Traversal depth (1-6)" },
        token_budget: { type: "integer", default: 2000, description: "Max output tokens" },
        demote_docs: { type: "boolean", default: true },
      },
      required: ["question"],
    },
  },
  {
    name: "get_node",
    description: "Get full details for a specific node by label or ID.",
    inputSchema: { type: "object", properties: { label: { type: "string" }, node_id: { type: "string" } } },
  },
  {
    name: "get_neighbors",
    description: "Get all direct neighbors of a node with edge details.",
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string" },
        node_id: { type: "string" },
        relation_filter: { type: "string" },
        token_budget: { type: "integer", default: 2000 },
      },
    },
  },
  {
    name: "get_community",
    description: "Get all nodes in a community by community ID.",
    inputSchema: {
      type: "object",
      properties: { community_id: { type: "integer" }, token_budget: { type: "integer", default: 2000 } },
      required: ["community_id"],
    },
  },
  {
    name: "god_nodes",
    description: "Return the most connected nodes - the core abstractions of the knowledge graph.",
    inputSchema: { type: "object", properties: { top_n: { type: "integer", default: 10 } } },
  },
  {
    name: "graph_stats",
    description: "Return summary statistics: node count, edge count, communities, confidence breakdown.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "shortest_path",
    description:
      "Find the shortest path between two concepts in the knowledge graph. Follows stored edge direction by default; set undirected=true to ignore it. Ends with the path's confidence, which is that of its weakest hop.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string" },
        target: { type: "string" },
        max_hops: { type: "integer", default: 8 },
        undirected: { type: "boolean", default: false },
      },
      required: ["source", "target"],
    },
  },
] as const;

export class GraphServer {
  private state: ReturnType<typeof loadGraph> | null = null;
  private mtime = 0;
  constructor(readonly graphPath: string) {}

  private g() {
    const m = existsSync(this.graphPath) ? statSync(this.graphPath).mtimeMs : 0;
    if (!this.state || m !== this.mtime) {
      this.state = loadGraph(this.graphPath);
      this.mtime = m;
    }
    return this.state;
  }

  call(name: string, a: Record<string, unknown>): string {
    const { G, communities, labels } = this.g();
    const label = String(a.label ?? a.node_id ?? "");
    switch (name) {
      case "query_graph":
        return queryGraph(G, String(a.question ?? ""), {
          mode: a.mode === "dfs" ? "dfs" : "bfs",
          depth: Number(a.depth ?? 3),
          tokenBudget: Number(a.token_budget ?? 2000),
          demoteDocs: a.demote_docs !== false,
        });
      case "get_node":
        return getNode(G, label);
      case "get_neighbors":
        return getNeighbors(
          G,
          label,
          a.relation_filter ? String(a.relation_filter) : undefined,
          Number(a.token_budget ?? 2000),
        );
      case "get_community":
        return getCommunity(G, communities, Number(a.community_id), Number(a.token_budget ?? 2000));
      case "god_nodes":
        return godNodes(G, Number(a.top_n ?? 10))
          .map((g, i) => `${i + 1}. ${g.label} - ${g.degree} edges`)
          .join("\n");
      case "graph_stats":
        return graphStats(G, communities);
      case "shortest_path": {
        const p = shortestPath(G, String(a.source), String(a.target), Number(a.max_hops ?? 8), a.undirected === true);
        if (!p) return `No path found between "${a.source}" and "${a.target}".`;
        return `${p.path.map((s, i) => (i === 0 ? s.label : `  --${s.via!.relation} [${s.via!.confidence}]--> ${s.label}`)).join("\n")}\nPath confidence: ${p.confidence}`;
      }
      default:
        void labels;
        throw new Error(`unknown tool ${name}`);
    }
  }

  resource(uri: string): string {
    const { G, communities, labels } = this.g();
    const report = join(dirname(this.graphPath), "GRAPH_REPORT.md");
    switch (uri) {
      case "graphify://report":
        return existsSync(report) ? readFileSync(report, "utf8") : "No GRAPH_REPORT.md";
      case "graphify://stats":
        return graphStats(G, communities);
      case "graphify://god-nodes":
        return godNodes(G)
          .map((g) => `${g.label} (${g.degree})`)
          .join("\n");
      case "graphify://surprises":
        return surprisingConnections(G, communities)
          .map((s) => `${s.source} --${s.relation}--> ${s.target} [${s.confidence}]`)
          .join("\n");
      case "graphify://questions":
        return suggestQuestions(G, communities, labels)
          .map((q) => `- ${q.question ?? ""} (${q.why})`)
          .join("\n");
      default:
        throw new Error(`unknown resource ${uri}`);
    }
  }

  /** JSON-RPC 2.0 MCP handler (protocol subset: initialize, tools/*, resources/*, ping). */
  handle(m: { id?: number | string; method: string; params?: Record<string, unknown> }): unknown {
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id: m.id, result });
    try {
      switch (m.method) {
        case "initialize":
          return ok({
            protocolVersion: (m.params?.protocolVersion as string) ?? "2025-06-18",
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: "agileforge-graphify", version: "1.0.0" },
          });
        case "ping":
          return ok({});
        case "tools/list":
          return ok({ tools: TOOLS });
        case "tools/call": {
          const p = m.params as { name: string; arguments?: Record<string, unknown> };
          return ok({ content: [{ type: "text", text: this.call(p.name, p.arguments ?? {}) }] });
        }
        case "resources/list":
          return ok({
            resources: ["report", "stats", "god-nodes", "surprises", "questions"].map((r) => ({
              uri: `graphify://${r}`,
              name: r,
              mimeType: r === "report" ? "text/markdown" : "text/plain",
            })),
          });
        case "resources/read": {
          const uri = String(m.params?.uri);
          return ok({ contents: [{ uri, mimeType: "text/plain", text: this.resource(uri) }] });
        }
        default:
          return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } };
      }
    } catch (e) {
      if (m.method === "tools/call")
        return ok({ content: [{ type: "text", text: String(e instanceof Error ? e.message : e) }], isError: true });
      return { jsonrpc: "2.0", id: m.id, error: { code: -32603, message: String(e) } };
    }
  }
}

/** Run the stdio MCP server (newline-delimited JSON-RPC). */
export function serveStdio(graphPath: string): void {
  const server = new GraphServer(graphPath);
  let buf = "";
  process.stdin.on("data", (d) => {
    buf += d.toString();
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg: { id?: number | string; method: string; params?: Record<string, unknown> };
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id === undefined) continue; // notifications
      process.stdout.write(`${JSON.stringify(server.handle(msg))}\n`);
    }
  });
}
