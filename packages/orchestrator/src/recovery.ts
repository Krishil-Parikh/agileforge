// Crash recovery on daemon start (TA §24.4): IN_FLIGHT tool calls → OUTCOME_UNKNOWN, reconcile worktrees with
// agent rows (repair missing ones from branch heads), release expired leases, resume the outbox, and flag the
// project "Recovery required" with a summary until the human resumes or restarts.
import { existsSync } from "node:fs";
import { repairWorktrees } from "@agileforge/gitops";
import { parseJson } from "@agileforge/store";
import type { ProjectRuntime } from "./hub.ts";
import type { RecoveryInfo } from "./views.ts";

export interface RecoveryReport {
  unknownTools: number;
  worktreesRepaired: number;
  leasesReleased: number;
  stuckTasks: number;
  summary: string;
}

export function recover(rt: ProjectRuntime): RecoveryReport | null {
  const p = rt.project;
  if (p.phase === "completed") return null;
  const now = Date.now();
  const unknown = rt.store.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM tool_executions WHERE project_id=$p AND state='IN_FLIGHT'",
    { p: p.id },
  )!.n;
  const stuck = rt.repos.tasks
    .where({ project_id: p.id })
    .filter((t) => ["working", "merging", "qa_testing"].includes(t.stage));
  let repaired: string[] = [];
  if (existsSync(p.repo_path)) {
    const expected = rt.repos.agents
      .where({ project_id: p.id })
      .filter((a) => a.worktree_path)
      .map((a) => {
        const t = stuck.find((x) => x.assigned_agent_id === a.id);
        return t?.branch ? { path: a.worktree_path!, branch: t.branch } : null;
      })
      .filter((x): x is { path: string; branch: string } => !!x);
    try {
      repaired = repairWorktrees(p.repo_path, expected);
    } catch {}
  }
  let released = 0;
  rt.tx(() => {
    if (unknown)
      rt.store.run("UPDATE tool_executions SET state='OUTCOME_UNKNOWN' WHERE project_id=$p AND state='IN_FLIGHT'", {
        p: p.id,
      });
    released = rt.store.run("UPDATE leases SET released_at=$n WHERE released_at IS NULL AND expires_at <= $n", {
      n: now,
    }).changes;
    for (const a of rt.repos.agents.where({ project_id: p.id })) {
      if (a.status === "working" || a.status === "waiting_input") rt.repos.agents.update(a.id, { status: "stopped" });
    }
  });
  if (!unknown && !repaired.length && !stuck.length) return null;
  const parts = [
    unknown ? `${unknown} tool call${unknown === 1 ? "" : "s"} with unknown outcome` : "",
    repaired.length ? `${repaired.length} worktree${repaired.length === 1 ? "" : "s"} repaired` : "",
    stuck.length
      ? `${stuck.length} task${stuck.length === 1 ? "" : "s"} interrupted (${stuck.map((t) => t.id).join(", ")})`
      : "",
    released ? `${released} expired lease${released === 1 ? "" : "s"} released` : "",
  ].filter(Boolean);
  const report: RecoveryReport = {
    unknownTools: unknown,
    worktreesRepaired: repaired.length,
    leasesReleased: released,
    stuckTasks: stuck.length,
    summary: parts.join(", "),
  };
  rt.tx(() => {
    rt.store.run("INSERT OR REPLACE INTO project_inputs (key, value_json) VALUES ('recovery', $v)", {
      v: JSON.stringify({ ...report, at: now }),
    });
    for (const t of stuck) {
      rt.repos.tasks.update(t.id, { stage: "blocked", updated_at: now });
      rt.emit({
        type: "task.stage_changed",
        taskId: t.id,
        payload: { from: t.stage, to: "blocked", reason: "daemon restarted mid-task" },
      });
    }
    rt.emit({
      type: "supervisor.alert",
      payload: { detector: "recovery", severity: "warn", message: `Recovery required: ${report.summary}` },
    });
  });
  return report;
}

export function recoveryInfo(rt: ProjectRuntime): RecoveryInfo {
  const row = rt.store.get<{ value_json: string }>("SELECT value_json FROM project_inputs WHERE key='recovery'");
  const r = parseJson<{ summary?: string } | null>(row?.value_json, null);
  return r ? { needed: true, ...(r.summary ? { summary: r.summary } : {}) } : { needed: false };
}

export function clearRecovery(rt: ProjectRuntime): void {
  rt.tx(() => rt.store.run("DELETE FROM project_inputs WHERE key='recovery'"));
}
