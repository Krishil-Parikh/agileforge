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
