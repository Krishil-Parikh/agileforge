// Turns two snapshots into the contract's `*.updated` / `message.created` events. Owner: apps/gateway.
import type { WireSnapshot } from "./wire.ts";

export interface Change {
  type: string;
  payload: unknown;
}

const LISTS = [
  ["agents", "agent.updated"],
  ["messages", "message.created"],
  ["skills", "skill.updated"],
  ["artifacts", "artifact.updated"],
  ["meets", "meet.updated"],
  ["sprints", "sprint.updated"],
  ["edges", "edge.updated"],
] as const;

/** Null when something disappeared: the contract has no "removed" event, so the caller resets the workspace. */
export function diffSnapshots(before: WireSnapshot, after: WireSnapshot): Change[] | null {
  const out: Change[] = [];
  for (const [key, type] of LISTS) {
    const old = new Map(before[key].map((x) => [x.id, x] as const));
    let kept = 0;
    for (const item of after[key]) {
      const was = old.get(item.id);
      if (was) kept++;
      // What was said stays said; only an open question can change (the plan it asks about was edited).
      const fixed = key === "messages" && !("question" in item && item.question);
      if (!was || (!fixed && JSON.stringify(was) !== JSON.stringify(item))) out.push({ type, payload: item });
    }
    if (kept < old.size) return null;
  }
  if (before.phaseId !== after.phaseId) out.push({ type: "phase.changed", payload: { phaseId: after.phaseId } });
  if (JSON.stringify(before.metrics) !== JSON.stringify(after.metrics))
    out.push({ type: "metrics.updated", payload: after.metrics });
  return out;
}

export function everything(s: WireSnapshot): Change[] {
  return [
    { type: "workspace.reset", payload: {} },
    ...LISTS.flatMap(([key, type]) => s[key].map((payload) => ({ type, payload }))),
    { type: "phase.changed", payload: { phaseId: s.phaseId } },
    { type: "metrics.updated", payload: s.metrics },
  ];
}
