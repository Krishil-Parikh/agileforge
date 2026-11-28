// Sprint planner (plan P9-04; TA §16.2): capacity from velocity history, priority pick over the backlog DAG,
// dependencies kept inside the sprint, and an editable plan the SME approves via the sprint_plan approval
// (raised by the SprintPlanning runner, P9-12). Pure logic; the orchestrator owns storage and approvals.
import { z } from "zod";
import type { TaskCard } from "./backlog.ts";

export const POINTS: Record<TaskCard["estimate"], number> = { XS: 1, S: 2, M: 3, L: 5, XL: 8 };
export const BASE_POINTS_PER_DEV = 4;
export const VelocityHistory = z.array(
  z.object({ sprint: z.number().int().positive(), committed: z.number(), completed: z.number() }),
);
export type SprintHistory = z.infer<typeof VelocityHistory>;

export interface SprintPlan {
  sprint: number;
  goal: string;
  taskIds: string[];
  points: number;
  capacity: number;
  /** Why tasks were skipped — shown on the Sprint Board planning view. */
  notes: string[];
}

/** Average completion ratio (completed/committed) over the last ≤3 sprints, clamped to 0.5–1.25; 1 without history. */
export function velocityFactor(history: SprintHistory): number {
  const recent = history.slice(-3).filter((h) => h.committed > 0);
  if (!recent.length) return 1;
  const avg = recent.reduce((a, h) => a + h.completed / h.committed, 0) / recent.length;
  return Math.max(0.5, Math.min(1.25, Math.round(avg * 100) / 100));
}

export function capacityPoints(developers: number, history: SprintHistory = []): number {
  return Math.max(3, Math.round(developers * BASE_POINTS_PER_DEV * velocityFactor(history)));
}

/**
 * Pick tasks in priority order (carried-over tasks first, then backlog order): add a task when its remaining
 * dependencies are in the sprint and its points fit; record a note for every skip. `done` lists already-merged
 * ids; `order` overrides the backlog sequence (e.g. DAG topological order).
 */
export function planSprint(o: {
  sprint: number;
  tasks: TaskCard[];
  developers: number;
  history?: SprintHistory;
  carried?: string[];
  done?: string[];
  order?: string[];
  goal?: string;
}): SprintPlan {
  const capacity = capacityPoints(o.developers, o.history ?? []);
  const done = new Set(o.done ?? []);
  const rank = new Map((o.order ?? o.tasks.map((t) => t.id)).map((id, i) => [id, i]));
  const carried = new Set(o.carried ?? []);
  const sorted = [...o.tasks].sort(
    (a, b) => Number(carried.has(b.id)) - Number(carried.has(a.id)) || (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0),
  );
  const notes: string[] = [];
  const picked: TaskCard[] = [];
  const inSprint = new Set<string>();
  const used = () => picked.reduce((a, t) => a + POINTS[t.estimate], 0);
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const task of sorted) {
      if (done.has(task.id) || inSprint.has(task.id) || task.estimate === "XL") continue;
      const open = task.depends_on.filter((d) => !done.has(d) && !inSprint.has(d));
      if (open.length) continue; // may unblock later in this planning pass-set
      const pts = POINTS[task.estimate];
      if (used() + pts > capacity) continue;
      picked.push(task);
      inSprint.add(task.id);
      progressed = true;
    }
  }
  // A ready task bigger than the whole capacity (one developer: 4 pts vs an L = 5) would otherwise never be planned
  // and the project would stall for good (live run: T-002/T-003 were both L). It runs alone in an otherwise-empty sprint.
  if (!picked.length) {
    const big = sorted.find((t) => !done.has(t.id) && t.estimate !== "XL" && t.depends_on.every((d) => done.has(d)));
    if (big) {
      picked.push(big);
      inSprint.add(big.id);
      notes.push(`${big.id}: ${POINTS[big.estimate]} pts exceeds capacity ${capacity}; planned alone`);
    }
  }
  for (const task of sorted) {
    if (done.has(task.id) || inSprint.has(task.id)) continue;
    if (task.estimate === "XL") notes.push(`${task.id}: XL estimate — split before planning`);
    else {
      const open = task.depends_on.filter((d) => !done.has(d) && !inSprint.has(d));
      if (open.length) notes.push(`${task.id}: waits on ${open.join(", ")} (not planned/done)`);
      else
        notes.push(
          `${task.id}: ${POINTS[task.estimate]} pts over remaining capacity ${Math.max(0, capacity - used())}`,
        );
    }
  }
  picked.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  const points = used();
  return {
    sprint: o.sprint,
    goal: o.goal ?? `Sprint ${o.sprint}: ${picked.length} tasks, ${points} pts (capacity ${capacity})`,
    taskIds: picked.map((t) => t.id),
    points,
    capacity,
    notes,
  };
}

/** SME edits on the Sprint Board: move a task in/out; re-validates deps and capacity before accepting. */
export function editPlan(
  plan: SprintPlan,
  o: { tasks: TaskCard[]; done?: string[]; add?: string[]; remove?: string[] },
): SprintPlan {
  const byId = new Map(o.tasks.map((t) => [t.id, t]));
  const done = new Set(o.done ?? []);
  let ids = plan.taskIds.filter((id) => !o.remove?.includes(id));
  for (const id of o.add ?? []) if (!ids.includes(id) && byId.has(id)) ids.push(id);
  // Never leave a task whose unfinished dependency was removed.
  const notes: string[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    const set = new Set(ids);
    for (const id of [...ids]) {
      const open = (byId.get(id)?.depends_on ?? []).filter((d) => !done.has(d) && !set.has(d));
      if (open.length) {
        ids = ids.filter((x) => x !== id);
        notes.push(`${id}: removed, dependency ${open[0]} not in plan`);
        changed = true;
      }
    }
  }
  const points = ids.reduce((a, id) => a + (byId.get(id) ? POINTS[byId.get(id)!.estimate] : 0), 0);
  if (points > plan.capacity) notes.push(`${points} pts exceeds capacity ${plan.capacity}`);
  return {
    ...plan,
    taskIds: ids,
    points,
    notes: [...plan.notes.filter((n) => !n.startsWith("removed-by-edit")), ...notes],
  };
}
