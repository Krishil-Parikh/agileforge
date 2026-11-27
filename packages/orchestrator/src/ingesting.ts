// `Ingesting` phase runner (TA §11/§12.4, plan P7-18): normalise the repo, run the ingestion pipeline with the
// wizard's inputs, stream `ingest.progress`, record degraded modes and the report, commit the vault onto
// `integrated` (so every worktree sees the same project memory), emit `ingest.completed`, then → team_forming
// (whose 📍 checkpoint is `post_ingestion`). Also: the post-merge refresh hook used by the integrator.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { commitPathsOnto, INTEGRATED } from "@agileforge/gitops";
import type { SemanticLLM } from "@agileforge/graphify";
import {
  DATASETS_DIR,
  type Describe,
  type IngestReport,
  refreshAfterMerge,
  runIngestion,
  STAGES,
  type Stage,
} from "@agileforge/ingest";
import type { Embedder } from "@agileforge/memory";
import { parseJson } from "@agileforge/store";
import type { ProjectRuntime } from "./hub.ts";
import type { PhaseRunner } from "./lifecycle.ts";
import { addDegradedMode, clearDegradedMode } from "./preflight.ts";
import { ensureRepo } from "./single-task.ts";

export interface IngestDeps {
  embedder?: Embedder;
  describe?: Describe;
  /** Graphify semantic pass over documents (the daemon passes its `cheap` model). */
  graphLLM?: (projectId: string) => SemanticLLM;
}

interface WizardInputs {
  documents?: string[];
  datasets?: string[];
  constraints?: string;
}

export const memoryDbPath = (rt: ProjectRuntime) => join(rt.paths.root, "project_memory.sqlite");
export const vaultDir = (rt: ProjectRuntime) => join(rt.project.repo_path, ".team-memory");

export function ingestReport(rt: ProjectRuntime): IngestReport | null {
  const row = rt.store.get<{ value_json: string }>("SELECT value_json FROM project_inputs WHERE key='ingest_report'");
  return parseJson<IngestReport | null>(row?.value_json, null);
}

export function ingestingRunner(deps: IngestDeps = {}): PhaseRunner {
  return {
    phase: "ingesting",
    async run({ rt }) {
      const repo = ensureRepo(rt);
      const wiz = parseJson<WizardInputs>(
        rt.store.get<{ value_json: string }>("SELECT value_json FROM project_inputs WHERE key='wizard'")?.value_json,
        {},
      );
      const last = new Map<Stage, number>();
      const report = await runIngestion({
        repo,
        memoryDb: memoryDbPath(rt),
        problemStatement: rt.project.problem_statement,
        constraints: (wiz.constraints ?? "")
          .split(/\r?\n/)
          .map((l) => l.replace(/^\s*[-*]\s*/, "").trim())
          .filter(Boolean),
        documents: wiz.documents ?? [],
        datasets: wiz.datasets ?? [],
        ...(deps.embedder ? { embedder: deps.embedder } : {}),
        ...(deps.describe ? { describe: deps.describe } : {}),
        ...(deps.graphLLM ? { graphLLM: deps.graphLLM(rt.id) } : {}),
        onProgress: (stage, pct, detail) => {
          const prev = last.get(stage) ?? -1;
          if (pct !== 100 && pct - prev < 10) return; // throttle: ~10 events per stage
          last.set(stage, pct);
          rt.tx(() =>
            rt.emit({
              type: "ingest.progress",
              payload: { step: stage, done: pct, total: 100, ...(detail ? { detail: detail.slice(0, 200) } : {}) },
            }),
          );
        },
      });
      for (const m of ["no_graphify", "no_embeddings"])
        if (report.degraded.includes(m))
          addDegradedMode(
            rt,
            m,
            m === "no_graphify"
              ? (report.errors.find((e) => e.stage === "graph")?.error ?? "graph build failed")
              : "no embedding model",
          );
        else clearDegradedMode(rt, m);
      // Uploaded datasets copied into the repo ship with the vault, so every worktree sees the same relative path.
      const paths = [".team-memory", ...(existsSync(join(repo, DATASETS_DIR)) ? [DATASETS_DIR] : [])];
      commitPathsOnto(repo, INTEGRATED, paths, "chore(memory): ingestion — graph, profiles, sources, datasets, index");
      rt.tx(() => {
        rt.store.run("INSERT OR REPLACE INTO project_inputs (key, value_json) VALUES ('ingest_report', $v)", {
          v: JSON.stringify(report),
        });
        rt.store.run("INSERT OR REPLACE INTO project_inputs (key, value_json) VALUES ('stack_tags', $v)", {
          v: JSON.stringify(report.stack.tags),
        });
        rt.emit({
          type: "ingest.completed",
          payload: {
            nodes: report.graph.nodes,
            edges: report.graph.edges,
            chunks: report.memory.chunks,
            datasets: report.datasets.length,
          },
        });
      });
      return { next: "team_forming", detail: `${report.graph.nodes} nodes, ${report.memory.chunks} chunks` };
    },
  };
}

/** After a merge into `integrated` (TA §12.4 staleness rule): refresh graph + index for the changed files. */
export async function refreshMemoryAfterMerge(rt: ProjectRuntime, changedFiles: string[], embedder?: Embedder) {
  const r = await refreshAfterMerge({
    repo: rt.project.repo_path,
    memoryDb: memoryDbPath(rt),
    changedFiles,
    ...(embedder ? { embedder } : {}),
  });
  commitPathsOnto(
    rt.project.repo_path,
    INTEGRATED,
    [".team-memory/graph", ".team-memory/index.md", ".team-memory/hot.md"],
    "chore(memory): refresh graph after merge",
  );
  return r;
}

export const INGEST_STAGES = STAGES;
