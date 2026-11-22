#!/usr/bin/env bun
// af-graphify — headless CLI matching Graphify's commands:
//   extract <root> [--out dir]        build graph.json + GRAPH_REPORT.md
//   update  <root> [--out dir]        incremental rebuild (AST cache by file hash)
//   query   "<question>" [--graph p] [--dfs] [--budget N]
//   path    <a> <b> [--graph p]
//   explain <label> [--graph p]
//   serve   [--graph p]               MCP stdio server
import { join, resolve } from "node:path";
import { loadGraph } from "./export.ts";
import { graphify } from "./index.ts";
import { getNode, queryGraph, shortestPath } from "./query.ts";
import { serveStdio } from "./serve.ts";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const graphPath = () => resolve(flag("graph") ?? join("graphify-out", "graph.json"));

async function main(): Promise<number> {
  const [cmd, a, b] = args;
  switch (cmd) {
    case "extract":
    case "update": {
      const root = resolve(a ?? ".");
      const r = await graphify(root, { ...(flag("out") ? { out: resolve(flag("out")!) } : {}) });
      console.log(
        `${r.G.nodeCount} nodes · ${r.G.edgeCount} edges · ${r.communities.size} communities → ${r.graphPath} (cache ${r.cache.hits} hit / ${r.cache.misses} miss)`,
      );
      return 0;
    }
    case "query":
      console.log(
        queryGraph(loadGraph(graphPath()).G, a ?? "", {
          mode: args.includes("--dfs") ? "dfs" : "bfs",
          tokenBudget: Number(flag("budget") ?? 2000),
        }),
      );
      return 0;
    case "path": {
      const p = shortestPath(loadGraph(graphPath()).G, a ?? "", b ?? "");
      if (!p) {
        console.log("No path found.");
        return 4;
      }
      console.log(p.path.map((s, i) => (i ? `  --${s.via!.relation}--> ${s.label}` : s.label)).join("\n"));
      return 0;
    }
    case "explain":
      console.log(getNode(loadGraph(graphPath()).G, a ?? ""));
      return 0;
    case "serve":
      serveStdio(graphPath());
      return -1;
    default:
      console.log(
        'usage: af-graphify extract|update <root> | query "<q>" | path <a> <b> | explain <label> | serve [--graph p]',
      );
      return 2;
  }
}

if (import.meta.main) {
  main().then((c) => {
    if (c >= 0) process.exit(c);
  });
}
