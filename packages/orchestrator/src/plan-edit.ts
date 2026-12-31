// The SME moves tasks in or out of the proposed sprint: dependencies and points are checked again, and the question
// that is waiting for an answer says what the plan says now. Owner: packages/orchestrator.
import { type Backlog, editPlan, flattenTasks, type SprintPlan } from "@agileforge/agile";
import { NotFoundError } from "@agileforge/shared";
import type { ProjectRuntime } from "./hub.ts";
import { readProjectInput, writeProjectInput } from "./team.ts";

export const planTitle = (p: SprintPlan): string =>
  `Sprint ${p.sprint} plan (${p.points}/${p.capacity} pts, ${p.taskIds.length} ${p.taskIds.length === 1 ? "task" : "tasks"})`;

export function editSprintPlan(rt: ProjectRuntime, change: { add?: string[]; remove?: string[] }): SprintPlan {
  const plan = readProjectInput<SprintPlan | null>(rt, "sprint_plan", null);
  if (!plan) throw new NotFoundError("sprint plan", rt.id);
  const backlog = readProjectInput<Backlog | null>(rt, "backlog", null);
  const done = rt.repos.tasks
    .where({ project_id: rt.id })
    .filter((t) => ["done", "canceled"].includes(t.stage))
    .map((t) => t.id);
  const edited = editPlan(plan, { tasks: backlog?.epics ? flattenTasks(backlog) : [], done, ...change });
  const next: SprintPlan = {
    ...edited,
    // A goal someone wrote stays; the counted one is counted again.
    goal: /^Sprint \d+: \d+ tasks?, /.test(plan.goal)
      ? `Sprint ${plan.sprint}: ${edited.taskIds.length} ${edited.taskIds.length === 1 ? "task" : "tasks"}, ${edited.points} pts (capacity ${edited.capacity})`
      : plan.goal,
    notes: [...new Set(edited.notes)].filter(
      (n) =>
        !edited.taskIds.includes(n.split(":")[0]!) &&
        (!/ pts exceeds capacity /.test(n) || edited.points > edited.capacity),
    ),
  };
  writeProjectInput(rt, "sprint_plan", next);
  const card = rt.repos.approvals
    .where({ project_id: rt.id, kind: "sprint_plan", status: "pending" })
    .sort((a, b) => b.created_at - a.created_at)[0];
  if (card) {
    const payload = { ...(JSON.parse(card.payload_json) as Record<string, unknown>), why: next.goal, plan: next };
    rt.tx(() => rt.repos.approvals.update(card.id, { title: planTitle(next), payload_json: JSON.stringify(payload) }));
  }
  return next;
}
