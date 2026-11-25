// Task control API (plan P9-13; DESIGN screen 11 keys): GET /tasks + /git for the board and Git screens;
// reassign / cancel / retry change a task's fate. Retry starts a FRESH session branch for the assigned agent
// (TA §11 checkpoint semantics: the old branch stays in the session file for audit). Cancelling releases the
// task's leases and drops it from the merge queue. Owner: apps/daemon.
import { aheadBehind, INTEGRATED, listWorktrees, revParse } from "@agileforge/gitops";
import type { ProjectHub, ProjectRuntime } from "@agileforge/orchestrator";
import { mergeQueue, taskView, writeSessionLeaf } from "@agileforge/orchestrator";
import { ConflictError, NotFoundError } from "@agileforge/shared";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

export interface TaskControlDeps {
  hub: ProjectHub;
  supervisor: { stop: (projectId: string, agentId: string, graceMs?: number) => Promise<void> };
  /** Re-enter the lifecycle (sprint_active re-dispatches working_queued tasks). */
  nudge: (rt: ProjectRuntime) => void;
}

export function taskControlRoutes(r: HttpRouter, deps: TaskControlDeps): void {
  const depsOf = (rt: ProjectRuntime, taskId: string): string[] =>
    rt.store
      .all<{ depends_on: string }>("SELECT depends_on FROM task_deps WHERE task_id=$t", { t: taskId })
      .map((r2) => r2.depends_on);

  r.get("/projects/:id/tasks", (_req, p) => {
    const rt = deps.hub.get(p.id!);
    const sprint = rt.store.get<{ id: string }>(
      "SELECT id FROM sprints WHERE project_id=$p AND status != 'completed' ORDER BY number DESC LIMIT 1",
      { p: rt.id },
    );
    const rows = rt.repos.tasks.where({ project_id: rt.id }, "sprint_id IS NULL, id");
    return json({
      sprintId: sprint?.id ?? null,
      tasks: rows.map((t) => taskView(t, depsOf(rt, t.id))),
      queue: mergeQueue(rt.id).view(),
    });
  });

  r.get("/projects/:id/git", (_req, p) => {
    const rt = deps.hub.get(p.id!);
    const repo = rt.project.repo_path;
    const integratedSha = trySha(repo, INTEGRATED);
    const wts = (integratedSha ? listWorktreesSafe(repo) : [])
      .filter((w) => !w.main && w.path.includes("worktrees"))
      .map((w) => {
        const ab = integratedSha && w.branch ? aheadBehind(repo, INTEGRATED, w.branch) : { ahead: 0, behind: 0 };
        return {
          agent: (w.branch ?? w.path.split("/").pop() ?? "?").replace(/^af\//, ""),
          branch: w.branch ?? "-",
          path: w.path,
          ahead: ab.ahead,
          behind: ab.behind,
        };
      });
    const conflicts = rt.log
      .after(rt.id, 0)
      .filter((e) => e.type === "git.conflict")
      .slice(-20)
      .map((e) => e.payload as { taskId: string; files: string[] });
    const shadowRefs = rt.repos.checkpointsFor(rt.id).length;
    return json({
      integratedSha,
      worktrees: wts,
      behindCount: wts.filter((w) => w.behind > 0).length,
      queue: mergeQueue(rt.id).view(),
      conflicts,
      shadowRefs,
    });
  });

  r.post("/projects/:id/plan", async (req, p) => {
    const rt = deps.hub.get(p.id!);
    const body = (await req.json().catch(() => ({}))) as { action?: string; taskId?: string };
    const stored = rt.store.get<{ value_json: string }>(
      "SELECT value_json FROM project_inputs WHERE key='sprint_plan'",
    );
    if (!stored) throw new NotFoundError("sprint plan", rt.id);
    const plan = JSON.parse(stored.value_json) as {
      taskIds: string[];
      points: number;
      capacity: number;
      [k: string]: unknown;
    };
    const taskId = String(body.taskId ?? "");
    if (body.action === "add") {
      if (!taskId || plan.taskIds.includes(taskId)) return json({ plan });
      plan.taskIds.push(taskId);
    } else if (body.action === "remove") {
      plan.taskIds = plan.taskIds.filter((x) => x !== taskId);
    } else throw new NotFoundError("plan action", String(body.action));
    rt.tx(() =>
      rt.store.run("INSERT OR REPLACE INTO project_inputs (key, value_json) VALUES ('sprint_plan', $v)", {
        v: JSON.stringify(plan),
      }),
    );
    deps.nudge(rt);
    return json({ plan });
  });

  r.post("/projects/:id/tasks/:tid/reassign", async (req, p) => {
    const rt = deps.hub.get(p.id!);
    const body = (await req.json().catch(() => ({}))) as { agentId?: string };
    const to = String(body.agentId ?? "");
    if (!to) throw new NotFoundError("agentId", to);
    const t = rt.repos.tasks.require(p.tid!);
    const from = t.assigned_agent_id;
    if (from && from !== to) await deps.supervisor.stop(rt.id, from).catch(() => undefined);
    rt.tx(() => {
      rt.repos.tasks.update(t.id, { assigned_agent_id: to, stage: "working_queued", updated_at: Date.now() });
      releaseLeases(rt, t.id, from ?? undefined);
      rt.emit({
        type: "task.stage_changed",
        taskId: t.id,
        payload: { from: t.stage, to: "working_queued", reason: `reassigned ${from ?? "-"} → ${to}` },
      });
    });
    deps.nudge(rt);
    return json(taskView(rt.repos.tasks.require(t.id), depsOf(rt, t.id)));
  });

  r.post("/projects/:id/tasks/:tid/cancel", async (req, p) => {
    const rt = deps.hub.get(p.id!);
    const body = (await req.json().catch(() => ({}))) as { reason?: string };
    const t = rt.repos.tasks.require(p.tid!);
    if (t.stage === "done") throw new ConflictError("cannot cancel a done task");
    if (t.assigned_agent_id) await deps.supervisor.stop(rt.id, t.assigned_agent_id).catch(() => undefined);
    rt.tx(() => {
      rt.repos.tasks.update(t.id, { stage: "canceled", updated_at: Date.now() });
      releaseLeases(rt, t.id, t.assigned_agent_id ?? undefined);
      rt.emit({
        type: "task.stage_changed",
        taskId: t.id,
        payload: { from: t.stage, to: "canceled", ...(body.reason ? { reason: String(body.reason) } : {}) },
      });
    });
    mergeQueue(rt.id).drop(t.id);
    deps.nudge(rt);
    return json({ canceled: t.id });
  });

  r.post("/projects/:id/tasks/:tid/retry", (_req, p) => {
    const rt = deps.hub.get(p.id!);
    const t = rt.repos.tasks.require(p.tid!);
    if (t.stage === "done") throw new ConflictError("task already done");
    // Fresh session branch: the next run starts from a null leaf (the loop also does this per attempt;
    // doing it here makes the intent explicit for manual retries).
    if (t.assigned_agent_id) {
      const agent = rt.repos.agents.get(t.assigned_agent_id);
      if (agent?.session_file) writeSessionLeaf(agent.session_file, null);
    }
    rt.tx(() => {
      rt.repos.tasks.update(t.id, { stage: "working_queued", attempts: t.attempts + 1, updated_at: Date.now() });
      releaseLeases(rt, t.id, t.assigned_agent_id ?? undefined);
      rt.emit({
        type: "task.stage_changed",
        taskId: t.id,
        payload: { from: t.stage, to: "working_queued", reason: "manual retry (fresh session)" },
      });
    });
    deps.nudge(rt);
    return json(taskView(rt.repos.tasks.require(t.id), depsOf(rt, t.id)));
  });
}

function releaseLeases(rt: ProjectRuntime, taskId: string, agentId?: string): void {
  rt.store.run(
    "UPDATE leases SET released_at = $t WHERE task_id=$k AND released_at IS NULL AND ($a IS NULL OR agent_id=$a)",
    {
      t: Date.now(),
      k: taskId,
      a: agentId ?? null,
    },
  );
}

function trySha(repo: string, ref: string): string | null {
  try {
    return revParse(repo, ref);
  } catch {
    return null;
  }
}

function listWorktreesSafe(repo: string): ReturnType<typeof listWorktrees> {
  try {
    return listWorktrees(repo);
  } catch {
    return [];
  }
}
