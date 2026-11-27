// Screen 14 (QA part) — QA & verification (design §6.14, plan P9-18): runs folded from qa.* events (newest
// first), the failing tests of the selected run, and the flaky list (flaky-marked results from the P9-09
// policy), plus (P11-11) the verifier's verdict and the RTM rebuilt from git on integrated.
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

export interface RtmView {
  req: string;
  tasks: string[];
  testFiles: string[];
  status: "passing" | "failing" | "untested" | "unimplemented";
}

export interface VerificationView {
  integratedSha: string | null;
  verification: { sha: string; allMet: boolean; gaps: { req: string; reason: string }[] } | null;
  rtm: RtmView[];
  reviewFlags: { taskId: string; files: string[] }[];
}

/** One-line verdict for the panel header. */
export function verdictLine(v: VerificationView | null): string {
  if (!v?.verification) return "not verified yet — runs at the end of the last sprint";
  const met = v.rtm.length - v.verification.gaps.length;
  return v.verification.allMet
    ? `ALL MET (${met}/${v.rtm.length}) at ${v.verification.sha.slice(0, 7)}`
    : `${v.verification.gaps.length} NOT MET at ${v.verification.sha.slice(0, 7)}: ${v.verification.gaps.map((g) => g.req).join(", ")}`;
}

export function QAScreen(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [sel, setSel] = createSignal(0);
  const fold = () => foldQa(app.state().events);
  const runs = () => fold().runs;
  const selected = () => runs()[sel()] ?? null;
  const [ver, setVer] = createSignal<VerificationView | null>(null);
  const load = () => {
    const id = app.projectId();
    if (id)
      void app.api
        .get<VerificationView>(`/projects/${id}/verification`)
        .then(setVer)
        .catch(() => setVer(null));
  };
  load();

  registerScreenKeys("qa", (k) => {
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(Math.max(0, runs().length - 1), s + 1));
    else if (k === "r") load();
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
        <Show when={selected()} fallback={<EmptyState screen="qa" theme={t()} message="Select a run." />}>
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
            ["r", "refresh RTM"],
          ]}
        />
      </Panel>
      <Panel theme={t()} title="Verification & RTM" width={58}>
        <text fg={ver()?.verification?.allMet ? t().ok : ver()?.verification ? t().danger : t().muted}>
          {verdictLine(ver())}
        </text>
        <Table<RtmView>
          theme={t()}
          rows={ver()?.rtm ?? []}
          empty="No PRD requirements yet."
          maxRows={14}
          columns={[
            { title: "REQ", width: 9, get: (r) => r.req },
            {
              title: "status",
              width: 14,
              get: (r) => r.status,
              color: (r) => (r.status === "passing" ? t().ok : r.status === "failing" ? t().danger : t().warn),
            },
            { title: "tasks", width: 14, get: (r) => r.tasks.join(",") || "—" },
            { title: "tests", width: 16, get: (r) => String(r.testFiles.length) },
          ]}
        />
        <Show when={(ver()?.reviewFlags ?? []).length}>
          <Badge theme={t()} text={`drift flags (${ver()!.reviewFlags.length})`} tone="warn" />
          <For each={ver()!.reviewFlags.slice(0, 6)}>
            {(f) => <text fg={t().warn}>{`${f.taskId}: ${f.files.slice(0, 3).join(", ")}`}</text>}
          </For>
        </Show>
      </Panel>
    </box>
  );
}
