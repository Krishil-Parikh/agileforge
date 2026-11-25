// Screen 14 (QA part) — QA & verification (design §6.14, plan P9-18): runs folded from qa.* events (newest
// first), the failing tests of the selected run, and the flaky list (flaky-marked results from the P9-09
// policy). Verification lands here fully in P11; this half is the QA board.
import type { AnyEvent } from "@agileforge/events";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, EmptyState, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";

export interface QaRun {
  runId: string;
  target: string;
  taskId: string | null;
  passed: number;
  failed: number;
  durationMs: number;
  at: number;
}

/** Fold qa.run_started/qa.test_result/qa.run_completed events into runs + failures + flaky marks. */
export function foldQa(events: AnyEvent[]): { runs: QaRun[]; failures: Record<string, string[]>; flaky: string[] } {
  const runs = new Map<string, QaRun>();
  const failures: Record<string, string[]> = {};
  const flaky = new Set<string>();
  for (const e of events) {
    if (e.type === "qa.run_started")
      runs.set(e.payload.runId, {
        runId: e.payload.runId,
        target: e.payload.target,
        taskId: e.taskId ?? null,
        passed: 0,
        failed: 0,
        durationMs: 0,
        at: e.seq,
      });
    else if (e.type === "qa.test_result") {
      const id = String(e.payload.runId);
      if (!runs.has(id))
        runs.set(id, {
          runId: id,
          target: "?",
          taskId: e.taskId ?? null,
          passed: 0,
          failed: 0,
          durationMs: 0,
          at: e.seq,
        });
      if (e.payload.status === "failed") {
        if (!failures[id]) failures[id] = [];
        failures[id].push(
          `${e.payload.testId}${e.payload.message ? `: ${String(e.payload.message).slice(0, 90)}` : ""}`,
        );
        runs.get(id)!.failed++;
      } else if (e.payload.status === "passed") runs.get(id)!.passed++;
      if (String(e.payload.message ?? "").startsWith("flaky:")) flaky.add(String(e.payload.testId));
    } else if (e.type === "qa.run_completed") {
      const r = runs.get(e.payload.runId);
      if (r)
        Object.assign(r, {
          passed: e.payload.passed,
          failed: e.payload.failed,
          durationMs: e.payload.durationMs,
          target: e.payload.target,
        });
    }
  }
  return { runs: [...runs.values()].reverse(), failures, flaky: [...flaky] };
}

export function QAScreen(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [sel, setSel] = createSignal(0);
  const fold = () => foldQa(app.state().events);
  const runs = () => fold().runs;
  const selected = () => runs()[sel()] ?? null;

  registerScreenKeys("qa", (k) => {
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(Math.max(0, runs().length - 1), s + 1));
    else return false;
    return true;
  });

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title={`Runs (${runs().length})`} width={64}>
        <Table<QaRun>
          theme={t()}
          selected={sel()}
          rows={runs()}
          empty="No QA runs yet — every merge request tests its candidate first."
          columns={[
            { title: "candidate", width: 30, get: (r) => r.target.replace(/^af\/qa\//, "") },
            { title: "task", width: 8, get: (r) => r.taskId ?? "—" },
            { title: "pass", width: 6, get: (r) => String(r.passed) },
            {
              title: "fail",
              width: 6,
              get: (r) => String(r.failed),
              color: (r) => (r.failed ? t().danger : t().ok),
            },
            { title: "ms", width: 7, get: (r) => String(r.durationMs) },
          ]}
        />
      </Panel>
      <Panel theme={t()} title="Latest failures" flexGrow={1}>
        <Show when={selected()} fallback={<EmptyState theme={t()} message="Select a run." />}>
          <For each={(fold().failures[selected()!.runId] ?? []).slice(0, 24)}>
            {(f) => <text fg={t().danger}>{f}</text>}
          </For>
          <Show when={!(fold().failures[selected()!.runId] ?? []).length}>
            <text fg={t().ok}>clean run</text>
          </Show>
        </Show>
        <Show when={fold().flaky.length}>
          <box flexDirection="row" gap={1}>
            <Badge theme={t()} text={`flaky (${fold().flaky.length})`} tone="warn" />
          </box>
          <For each={fold().flaky.slice(0, 12)}>{(f) => <text fg={t().warn}>{f}</text>}</For>
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["j/k", "run"],
            ["(verification in P11)", ""],
          ]}
        />
      </Panel>
    </box>
  );
}
