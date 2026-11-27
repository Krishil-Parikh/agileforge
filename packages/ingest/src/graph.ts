// Code graph build (TA §12.4 steps 1–3, plan P7-04/P7-05) with AgileForge's own Graphify — a TypeScript port of
// Graphify-Labs/graphify in packages/graphify (detect → tree-sitter extract with EXTRACTED/INFERRED/AMBIGUOUS
// confidence and rationale nodes → build → Louvain communities → god nodes / surprises / questions →
// GRAPH_REPORT.md → node-link graph.json → MCP server). No external CLI is needed. The work directory
// (<repo>/.agileforge/cache/graphify, git-excluded) holds the per-file AST cache, so a post-merge refresh only
// re-parses changed files. Outputs are copied to .team-memory/graph/.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { graphify, type SemanticLLM } from "@agileforge/graphify";
import { CodeGraph } from "@agileforge/memory";

export interface GraphBuild {
  producer: "agileforge-graphify";
  graph: CodeGraph;
  path: string;
  degraded: boolean;
  reason?: string;
  incremental: boolean;
  communities: number;
  cache: { hits: number; misses: number };
  tokens: { input: number; output: number };
}

export const graphDir = (repo: string) => join(repo, ".team-memory", "graph");
export const graphPath = (repo: string) => join(graphDir(repo), "graph.json");
export const graphWorkDir = (repo: string) => join(repo, ".agileforge", "cache", "graphify");

function headCommit(repo: string): string | null {
  const r = Bun.spawnSync(["git", "rev-parse", "integrated"], {
    windowsHide: true,
    cwd: repo,
    stdout: "pipe",
    stderr: "pipe",
  });
  return r.exitCode === 0 ? r.stdout.toString().trim() : null;
}

export async function buildGraph(
  repo: string,
  opts: { changedFiles?: string[]; llm?: SemanticLLM; onProgress?: (done: number, total: number) => void } = {},
): Promise<GraphBuild> {
  const incremental = !!opts.changedFiles && existsSync(graphPath(repo));
  const out = graphWorkDir(repo);
  const r = await graphify(repo, {
    out,
    commit: headCommit(repo),
    exclude: [".team-memory/**", ".agileforge/**"],
    ...(opts.llm ? { llm: opts.llm } : {}),
    onProgress: (stage, d, t) => stage === "extract" && opts.onProgress?.(d, t),
  });
  mkdirSync(graphDir(repo), { recursive: true });
  copyFileSync(r.graphPath, graphPath(repo));
  copyFileSync(r.reportPath, join(graphDir(repo), "GRAPH_REPORT.md"));
  const graph = CodeGraph.load(graphPath(repo))!;
  return {
    producer: "agileforge-graphify",
    graph,
    path: graphPath(repo),
    degraded: false,
    incremental,
    communities: r.communities.size,
    cache: r.cache,
    tokens: r.tokens,
  };
}
