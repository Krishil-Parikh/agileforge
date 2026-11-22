// Preflight phase (TA §21.1–21.2): scan the machine against what the project needs; for every missing tool raise an
// env_install approval card (command, why, what changes, reversible?, what skipping means). Install → run it in a
// streamed pane and verify; skip → record a degraded mode and re-plan; manual → wait and re-check. One missing tool
// never fails the project.
import {
  type EnvCheck,
  install,
  modeById,
  type Need,
  needsFromTags,
  recipesFor,
  scan,
  toolById,
} from "@agileforge/env";
import { parseJson } from "@agileforge/store";
import { requestApproval, waitForApproval } from "./approvals.ts";
import type { ProjectRuntime } from "./hub.ts";

export function degradedModes(rt: ProjectRuntime): string[] {
  return parseJson<string[]>(rt.project.degraded_modes_json, []);
}

export function addDegradedMode(rt: ProjectRuntime, mode: string, reason: string): void {
  const cur = degradedModes(rt);
  if (cur.includes(mode)) return;
  rt.tx(() => {
    rt.repos.projects.update(rt.id, { degraded_modes_json: JSON.stringify([...cur, mode]), updated_at: Date.now() });
    rt.emit({ type: "env.degraded", payload: { mode, reason } });
  });
}

export function clearDegradedMode(rt: ProjectRuntime, mode: string): void {
  const cur = degradedModes(rt);
  if (!cur.includes(mode)) return;
  rt.tx(() =>
    rt.repos.projects.update(rt.id, {
      degraded_modes_json: JSON.stringify(cur.filter((m) => m !== mode)),
      updated_at: Date.now(),
    }),
  );
}

/** The approval card for one missing tool (design §6.3). */
export function installCard(c: EnvCheck) {
  const spec = toolById(c.id);
  const recipes = recipesFor(c.id);
  const mode = spec?.degradedMode ? modeById(spec.degradedMode) : undefined;
  return {
    why: `${c.label} is ${c.status}${c.detail ? ` (${c.detail})` : ""}; needed by ${c.neededBy.join(", ") || "this project"}.`,
    command: recipes[0]?.command ?? "(no automatic recipe for this OS — install it yourself, then re-check)",
    impact: recipes[0]?.note ?? `Installs ${c.label}${recipes[0]?.elevated ? " (needs admin rights)" : ""}.`,
    reversible: !!recipes[0]?.undo,
    ...(recipes[0]?.undo ? { undo: recipes[0].undo } : {}),
    skip: mode ? `Skipping records degraded mode ${mode.id}: ${mode.effect}` : "Skipping continues without it.",
    options: [
      { id: "install", label: "Install" },
      { id: "manual", label: "I'll install it myself" },
      { id: "skip", label: mode ? `Skip (${mode.id})` : "Skip" },
      { id: "custom", label: "Custom instruction" },
    ],
    tool: c.id,
  };
}

export interface PreflightOptions {
  needs?: Need[];
  /** Resolve install/skip decisions without a human (evals, tests). */
  auto?: "skip" | "install";
  signal?: AbortSignal;
  scanFn?: typeof scan;
}

export interface PreflightResult {
  ok: string[];
  installed: string[];
  degraded: string[];
  pending: string[];
}

export async function runPreflight(rt: ProjectRuntime, opts: PreflightOptions = {}): Promise<PreflightResult> {
  const needs = opts.needs ?? needsFromTags([]);
  const doScan = opts.scanFn ?? scan;
  const first = doScan(needs);
  const s = { ok: first.checks.filter((c) => c.status === "ok").length, missing: 0, optional: 0 };
  const missing = first.checks.filter((c) => c.neededBy.length > 0 && c.status !== "ok");
  rt.tx(() =>
    rt.emit({
      type: "env.scan_completed",
      payload: {
        ok: s.ok,
        missing: missing.length,
        optional: first.checks.filter((c) => c.status === "optional").length,
      },
    }),
  );
  const res: PreflightResult = {
    ok: first.checks.filter((c) => c.status === "ok").map((c) => c.id),
    installed: [],
    degraded: [],
    pending: [],
  };
  for (const c of missing) {
    rt.tx(() => rt.emit({ type: "env.missing", payload: { tool: c.id, neededBy: c.neededBy } }));
    let decision = opts.auto;
    let approvalId: string | null = null;
    if (!decision) {
      const a = requestApproval(rt, {
        kind: "env_install",
        title: `Install ${c.label}?`,
        payload: installCard(c),
        dedupeKey: `env:${c.id}`,
      });
      approvalId = a.id;
      const d = await waitForApproval(rt, a.id, opts.signal);
      const choice =
        (d.response?.option as string | undefined) ??
        (d.status === "approved" ? "install" : d.status === "skipped" ? "skip" : "skip");
      decision = choice === "install" ? "install" : choice === "manual" ? undefined : "skip";
      if (choice === "manual") {
        // Re-check loop: the human installs it; we re-scan when they say so (a new approval asks again).
        const again = doScan(needs).checks.find((x) => x.id === c.id);
        if (again?.status === "ok") {
          res.installed.push(c.id);
          continue;
        }
        res.pending.push(c.id);
        continue;
      }
    }
    if (decision === "install") {
      const r = await install(c.id, {
        onOutput: (chunk) =>
          rt.tx(() =>
            rt.emit({
              type: "tool.output",
              payload: { callId: approvalId ?? `install-${c.id}`, chunk, stream: "stdout" },
            }),
          ),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      if (r.ok) {
        res.installed.push(c.id);
        rt.tx(() =>
          rt.emit({ type: "env.installed", payload: { tool: c.id, ...(r.version ? { version: r.version } : {}) } }),
        );
        const m = toolById(c.id)?.degradedMode;
        if (m) clearDegradedMode(rt, m);
        continue;
      }
    }
    const mode = toolById(c.id)?.degradedMode;
    if (mode) {
      addDegradedMode(rt, mode, `${c.label} ${decision === "install" ? "install failed" : "skipped"}`);
      res.degraded.push(mode);
    }
  }
  return res;
}
