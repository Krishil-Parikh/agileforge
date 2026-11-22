// Screen 04 Ingestion (design §6.4): one progress bar per pipeline stage (from ingest.progress events), then the
// graph summary, detected stack, dataset profiles and lint/degraded notes once ingest.completed arrives.
import type { AnyEvent } from "@agileforge/events";
import { createEffect, createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, EmptyState, KeyHints, Panel, ProgressBar } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";

export const STAGES = ["vault", "stack", "graph", "datasets", "documents", "index", "embed", "lint"] as const;

export interface StageState {
  pct: number;
  detail?: string;
}

/** Fold ingest.progress events into per-stage progress (latest event wins). */
export function stageProgress(events: AnyEvent[]): Record<string, StageState> {
  const out: Record<string, StageState> = {};
  for (const e of events) {
    if (e.type !== "ingest.progress") continue;
    const p = e.payload as { step: string; done: number; total: number; detail?: string };
    out[p.step] = { pct: Math.round((p.done / Math.max(1, p.total)) * 100), ...(p.detail ? { detail: p.detail } : {}) };
  }
  return out;
}

interface Report {
  stack: { tags: string[]; languages: Record<string, number> };
  graph: { producer: string; nodes: number; edges: number; files: number; communities: number; reason?: string };
  datasets: Array<{ name: string; rows: number; columns: number }>;
  documents: Array<{ note: string; kind: string }>;
  memory: { notes: number; chunks: number; embedded: number; embedModel: string | null };
  degraded: string[];
  lint: Array<{ path: string; rule: string; message: string }>;
  errors: Array<{ stage: string; item: string; error: string }>;
  durationMs: number;
}

export function Ingestion(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [report, setReport] = createSignal<Report | null>(null);
  const events = () => app.state().events;
  const progress = () => stageProgress(events());
  const done = () => events().some((e) => e.type === "ingest.completed");
  const load = () =>
    app.projectId() &&
    void app.api
      .get<{ report: Report | null }>(`/projects/${app.projectId()}/ingest`)
      .then((r) => setReport(r.report))
      .catch(() => undefined);
  createEffect(() => {
    if (done()) load();
  });
  load();
  registerScreenKeys("ingestion", (k) => {
    if (k === "r") load();
    else if (k === "g") app.navigate("graph");
    else if (k === "m") app.navigate("memory");
    else if (k === "R" && app.projectId())
      void app.api.post(`/projects/${app.projectId()}/ingest`, {}).catch((e) => app.notify(String(e), "warn"));
    else return false;
    return true;
  });
  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title="Pipeline" width={56}>
        <For each={[...STAGES]}>
          {(s) => (
            <box flexDirection="row" gap={1}>
              <text fg={(progress()[s]?.pct ?? 0) >= 100 ? t().ok : t().fg}>{s.padEnd(10)}</text>
              <ProgressBar
                theme={t()}
                frac={(progress()[s]?.pct ?? 0) / 100}
                width={22}
                tone={(progress()[s]?.pct ?? 0) >= 100 ? "ok" : "info"}
              />
              <text fg={t().muted}>{(progress()[s]?.detail ?? "").slice(0, 18)}</text>
            </box>
          )}
        </For>
        <Show when={report()?.degraded.length}>
          <box flexDirection="row" gap={1}>
            <For each={report()!.degraded}>{(d) => <Badge theme={t()} text={d} tone="warn" />}</For>
          </box>
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["g", "graph"],
            ["m", "memory"],
            ["R", "re-run"],
            ["r", "refresh"],
          ]}
        />
      </Panel>
      <Panel theme={t()} title="Result" flexGrow={1}>
        <Show
          when={report()}
          fallback={
            <EmptyState
              theme={t()}
              message={Object.keys(progress()).length ? "Ingesting…" : "Ingestion has not started."}
              hint="start the project from the wizard"
            />
          }
        >
          {(r: () => Report) => (
            <box flexDirection="column" gap={1}>
              <text
                fg={t().fg}
              >{`Graph (${r().graph.producer}): ${r().graph.files} files · ${r().graph.nodes} nodes · ${r().graph.edges} edges · ${r().graph.communities} communities`}</text>
              <Show when={r().graph.reason}>
                <text fg={t().warn}>{r().graph.reason!}</text>
              </Show>
              <text fg={t().fg}>{`Stack: ${r().stack.tags.join(", ") || "none detected"}`}</text>
              <text
                fg={t().fg}
              >{`Memory: ${r().memory.notes} notes · ${r().memory.chunks} chunks · ${r().memory.embedModel ? `${r().memory.embedded} vectors (${r().memory.embedModel})` : "keyword + graph retrieval (no embeddings)"}`}</text>
              <Show when={r().datasets.length}>
                <text fg={t().accent}>Datasets</text>
                <For each={r().datasets}>
                  {(d) => (
                    <text
                      fg={t().fg}
                    >{`  ${d.name}: ${d.rows.toLocaleString("en-US")} rows × ${d.columns} columns`}</text>
                  )}
                </For>
              </Show>
              <Show when={r().documents.length}>
                <text fg={t().accent}>{`Documents: ${r().documents.length}`}</text>
              </Show>
              <Show when={r().errors.length}>
                <For each={r().errors}>
                  {(e) => <text fg={t().danger}>{`✕ ${e.stage} ${e.item}: ${e.error}`}</text>}
                </For>
              </Show>
              <text
                fg={t().muted}
              >{`${r().lint.length} vault lint issues · ${(r().durationMs / 1000).toFixed(1)} s`}</text>
            </box>
          )}
        </Show>
      </Panel>
    </box>
  );
}
