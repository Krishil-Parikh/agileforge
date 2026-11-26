// Task DAG (plan P9-02; TA §16.2–16.3): build from `depends_on`, reject cycles, and expose the scheduler's
// questions — is the set ready (all deps merged), what runs next, and what can run in parallel given lease
// (allowed_paths) overlap and contract state. Pure graph logic; the orchestrator owns the DB side.
export interface DagTask {
  id: string;
  depends_on: string[];
  allowed_paths: string[];
  contracts: string[];
}

export interface Dag {
  nodes: Map<string, DagTask>;
  /** id → tasks that depend on it. */
  downstream: Map<string, string[]>;
  order: string[];
}

export class DagCycleError extends Error {}
export class DagUnknownDepError extends Error {}

export function buildDag(tasks: DagTask[]): Dag {
  const nodes = new Map(tasks.map((t) => [t.id, t]));
  for (const t of tasks)
    for (const d of t.depends_on) if (!nodes.has(d)) throw new DagUnknownDepError(`${t.id} -> ${d}`);
  const downstream = new Map<string, string[]>(tasks.map((t) => [t.id, []]));
  for (const t of tasks) for (const d of t.depends_on) downstream.get(d)!.push(t.id);
  // Kahn's algorithm; a leftover frontier means a cycle.
  const indeg = new Map(tasks.map((t) => [t.id, t.depends_on.length]));
  const queue = tasks.filter((t) => t.depends_on.length === 0).map((t) => t.id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const nx of downstream.get(id) ?? []) {
      indeg.set(nx, indeg.get(nx)! - 1);
      if (indeg.get(nx) === 0) queue.push(nx);
    }
  }
  if (order.length !== nodes.size) {
    const stuck = [...nodes.keys()].filter((k) => !order.includes(k)).sort();
    throw new DagCycleError(`cycle among: ${stuck.join(", ")}`);
  }
  return { nodes, downstream, order };
}

/** Task lifecycle states: the §16.6 stages plus the scheduler's own ready/blocked vocabulary. */
export type TaskState =
  | "pending"
  | "ready"
  | "working_queued"
  | "working"
  | "merging"
  | "qa_testing"
  | "blocked"
  | "needs_human_answer"
  | "needs_human_review"
  | "merged"
  | "done"
  | "canceled";

/** A dependency counts as satisfied when its result is in `integrated` (merged/done). */
const depSatisfied = (s: TaskState | undefined): boolean => s === "merged" || s === "done";
const notStartable = (s: TaskState | undefined): boolean =>
  s === undefined ||
  depSatisfied(s) ||
  s === "canceled" ||
  ["working", "merging", "qa_testing", "blocked", "needs_human_answer", "needs_human_review"].includes(s ?? "");

/** Tasks that may start now: not settled/running/blocked, and every dependency is merged/done. */
export function readySet(dag: Dag, state: Map<string, TaskState>): string[] {
  return dag.order.filter((id) => {
    if (notStartable(state.get(id))) return false;
    return dag.nodes.get(id)!.depends_on.every((d) => depSatisfied(state.get(d)));
  });
}

/** Glob-ish path overlap (`**` spans segments and matches the directory itself, `*` stays in-segment). */
function toRe(g: string): RegExp {
  const trailing = g.endsWith("/**");
  const core = (trailing ? g.slice(0, -3) : g).replace(/^\.\//, "").replace(/\/+$/, "");
  const rx = core
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${rx}${trailing ? "(?:/.*)?" : ""}$`);
}

export function pathsOverlap(a: string[], b: string[]): boolean {
  return a.some((p) => b.some((q) => toRe(p).test(q) || toRe(q).test(p)));
}

/**
 * The parallel batch the scheduler may start now (§16.2 step 3): greedy over DAG order — a task joins the
 * batch only if it shares no path with a member, and shares no *un-agreed* contract with one.
 * `contractState(id)` returns "agreed" | "proposed" | … for tasks that share a contract.
 * `running` are tasks already in flight: they count as batch members, so a task started on a later tick is held to
 * the same rules (without this, the second of a pair sharing an un-agreed contract started one tick later).
 */
export function parallelBatch(
  dag: Dag,
  ready: string[],
  contractState: (id: string) => Record<string, string> = () => ({}),
  running: string[] = [],
): string[] {
  const batch: string[] = [];
  const members = (): string[] => [...running.filter((r) => dag.nodes.has(r)), ...batch];
  for (const id of dag.order.filter((x) => ready.includes(x))) {
    const task = dag.nodes.get(id)!;
    const clash = members().some((bid) => {
      const other = dag.nodes.get(bid)!;
      if (pathsOverlap(task.allowed_paths, other.allowed_paths)) return true;
      const shared = task.contracts.filter((c) => other.contracts.includes(c));
      if (!shared.length) return false;
      const mine = contractState(id);
      return shared.some((c) => mine[c] !== "agreed");
    });
    if (!clash) batch.push(id);
  }
  return batch;
}

/** Tasks that must wait for `id` (transitively) — used to notify on merge and to lay out the DAG view. */
export function impacted(dag: Dag, id: string): string[] {
  const out = new Set<string>();
  const walk = (x: string) => {
    for (const nx of dag.downstream.get(x) ?? [])
      if (!out.has(nx)) {
        out.add(nx);
        walk(nx);
      }
  };
  walk(id);
  return [...out];
}

/** Depth layer per task (for the TUI DagView columns). */
export function layers(dag: Dag): Map<string, number> {
  const out = new Map<string, number>();
  for (const id of dag.order) {
    const deps = dag.nodes.get(id)!.depends_on;
    out.set(id, deps.length ? Math.max(...deps.map((d) => out.get(d) ?? 0)) + 1 : 0);
  }
  return out;
}
