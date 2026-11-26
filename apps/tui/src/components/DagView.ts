// Sprint DAG renderer (design §6.6/§6.11, plan P9-14): layers per dependency depth, columns left→right,
// ready/working/done marks. Pure layout so tests can assert it without a terminal.
export interface DagNode {
  id: string;
  title: string;
  dependsOn: string[];
  stage: string;
}

const MARK: Record<string, string> = {
  done: "✓",
  working: "▶",
  merging: "⇉",
  qa_testing: "⚗",
  blocked: "✗",
  canceled: "⊘",
  working_queued: "○",
};

/** Column per dependency layer; unknown deps ignored (the server validated the DAG at planning). */
export function dagColumns(nodes: DagNode[]): DagNode[][] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depth = new Map<string, number>();
  const visit = (id: string, stack: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (stack.has(id)) return 0; // defensive against cycles (scheduler rejects them upstream)
    stack.add(id);
    const deps = (byId.get(id)?.dependsOn ?? []).filter((d) => byId.has(d));
    const d = deps.length ? Math.max(...deps.map((x) => visit(x, stack))) + 1 : 0;
    stack.delete(id);
    depth.set(id, d);
    return d;
  };
  for (const n of nodes) visit(n.id, new Set());
  const max = Math.max(0, ...[...depth.values()]);
  const cols: DagNode[][] = Array.from({ length: max + 1 }, () => []);
  for (const n of nodes) cols[depth.get(n.id) ?? 0]!.push(n);
  return cols;
}

/** "T-001 ✓" style cell; title truncated to width. */
export const dagCell = (n: DagNode, width = 18): string =>
  `${n.id} ${MARK[n.stage] ?? "○"} ${n.title.slice(0, Math.max(2, width - n.id.length - 3))}`;

export function dagLines(nodes: DagNode[], maxWidth = 110): string[] {
  const cols = dagColumns(nodes);
  const w = Math.max(14, Math.floor(maxWidth / Math.max(1, cols.length)) - 1);
  const rows = Math.max(...cols.map((c) => c.length), 0);
  const lines: string[] = [];
  for (let r = 0; r < rows; r++) {
    const cells = cols.map((c) => (c[r] ? dagCell(c[r]!, w) : "".padEnd(w)));
    lines.push(cells.join(" │ ").trimEnd());
  }
  return lines;
}

// ---- Parallel lanes + contract edges (design §6.8, plan P10-14) ----

export interface LaneNode extends DagNode {
  lane: string | null;
  /** Contract names from the task card. */
  contracts: string[];
}

export interface ContractEdgeInfo {
  name: string;
  version: number;
  status: string;
}

const CONTRACT_MARK: Record<string, string> = {
  proposed: "?",
  agreed: "=",
  fulfilled: "◐",
  verified: "●",
  broken: "✗",
};

/**
 * One block per lane (parallel developers side by side in time, one lane per row group). A dependency on a task
 * in another lane is shown as `↖T-001` so cross-lane waits stay visible.
 */
export function laneLines(nodes: LaneNode[], maxWidth = 110): string[] {
  const lanes = [...new Set(nodes.map((n) => n.lane ?? "unassigned"))];
  const laneOf = new Map(nodes.map((n) => [n.id, n.lane ?? "unassigned"]));
  const out: string[] = [];
  for (const lane of lanes) {
    const mine = nodes.filter((n) => (n.lane ?? "unassigned") === lane);
    out.push(`── ${lane} (${mine.length}) ${"─".repeat(Math.max(0, Math.min(60, maxWidth) - lane.length - 8))}`);
    // In-lane layout; cross-lane deps become a marker on the cell instead of a column shift.
    const local = mine.map((n) => {
      const cross = n.dependsOn.filter((d) => laneOf.has(d) && laneOf.get(d) !== lane);
      return {
        ...n,
        dependsOn: n.dependsOn.filter((d) => laneOf.get(d) === lane),
        title: cross.length ? `${cross.map((d) => `↖${d}`).join(" ")} ${n.title}` : n.title,
      };
    });
    for (const l of dagLines(local, maxWidth)) out.push(`  ${l}`);
  }
  return out;
}

/** `⇄ orders-api v2 = agreed: T-001 (backend) ↔ T-002 (frontend)` — tasks that share a contract (TA §16.4). */
export function contractEdges(nodes: LaneNode[], contracts: ContractEdgeInfo[]): string[] {
  const byName = new Map(contracts.map((c) => [c.name, c]));
  const names = [...new Set(nodes.flatMap((n) => n.contracts))].sort();
  return names.map((name) => {
    const tasks = nodes.filter((n) => n.contracts.includes(name)).map((n) => `${n.id} (${n.lane ?? "-"})`);
    const c = byName.get(name);
    const state = c ? `v${c.version} ${CONTRACT_MARK[c.status] ?? "?"} ${c.status}` : "not proposed";
    return `⇄ ${name} ${state}: ${tasks.join(" ↔ ")}`;
  });
}
