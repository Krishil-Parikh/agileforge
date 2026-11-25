// Retrospective + backlog grooming (plan P9-11; TA §16.7). Retro: per-agent went well / went badly / team
// agreements, written under the sprint; the agreements become a prompt fragment the SprintActive runner
// injects into each agent. Grooming: after a retro the Scrum Master re-orders / re-estimates / splits / drops
// backlog tasks — a structured op list applied here, persisted by the runner. Pure; no fs, no events (TA §6.3).
import { z } from "zod";
import type { Backlog, TaskCard } from "../backlog.ts";

export const RetroRound = z.object({
  wentWell: z.array(z.string()).default([]),
  wentBadly: z.array(z.string()).default([]),
  agreements: z.array(z.string()).default([]),
});
export type Retro = z.infer<typeof RetroRound>;

const bullets = (list: string[]): string[] => (list.length ? list.map((x) => `- ${x}`) : ["- (none)"]);

export function renderRetroMd(
  sprint: number,
  at: string,
  rounds: Record<string, Retro>,
  names: Record<string, string>,
): string {
  const flat = (k: keyof Retro): string[] => Object.values(rounds).flatMap((r) => r[k] as string[]);
  return [
    `# Sprint retro — sprint ${sprint}`,
    `_${at}_`,
    "",
    "## What went well",
    ...bullets(flat("wentWell")),
    "",
    "## What went badly",
    ...bullets(flat("wentBadly")),
    "",
    "## Team agreements (next sprint)",
    ...bullets(flat("agreements")),
    "",
    "## Per agent",
    ...Object.entries(rounds).map(([id, r]) => `- **${names[id] ?? id}**: ${r.agreements.join("; ") || "—"}`),
    "",
  ].join("\n");
}

/** The retro agreements become a prompt fragment injected into each agent (SprintActive, P9-12). */
export function agreementsPrompt(rounds: Record<string, Retro>): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const r of Object.values(rounds)) {
    for (const a of r.agreements) {
      if (seen.has(a)) continue;
      seen.add(a);
      lines.push(`- ${a}`);
    }
  }
  return lines.length ? `Team agreements from the last retro:\n${lines.join("\n")}` : "";
}

// ---- backlog grooming ----

const EstimateSchema = z.enum(["XS", "S", "M", "L", "XL"]);

export const GroomOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("reorder"), id: z.string(), before: z.string().optional() }),
  z.object({ op: z.literal("reestimate"), id: z.string(), estimate: EstimateSchema }),
  z.object({ op: z.literal("drop"), id: z.string(), reason: z.string() }),
  z.object({
    op: z.literal("split"),
    id: z.string(),
    into: z.array(z.object({ title: z.string(), estimate: EstimateSchema })).min(2),
  }),
]);
export type GroomOpT = z.infer<typeof GroomOp>;

/** Apply groom ops to a backlog (clone); unknown ids are noted and skipped, never fatal. */
export function groomBacklog(backlog: Backlog, ops: GroomOpT[]): { backlog: Backlog; notes: string[] } {
  const b: Backlog = JSON.parse(JSON.stringify(backlog));
  const notes: string[] = [];
  const allTasks = (): TaskCard[] => b.epics.flatMap((e) => e.stories.flatMap((s) => s.tasks));
  const findTask = (id: string): { story: { tasks: TaskCard[] }; index: number } | null => {
    for (const e of b.epics)
      for (const s of e.stories) {
        const i = s.tasks.findIndex((t) => t.id === id);
        if (i >= 0) return { story: s, index: i };
      }
    return null;
  };
  const nextNumber = (): number =>
    allTasks().reduce((m, t) => Math.max(m, Number(/T-(\d+)/.exec(t.id)?.[1] ?? 0)), 0) + 1;
  for (const op of ops) {
    if (op.op === "drop" || op.op === "reestimate" || op.op === "split" || op.op === "reorder") {
      const hit = findTask(op.id);
      if (!hit) {
        notes.push(`unknown id ${op.id} — skipped`);
        continue;
      }
      if (op.op === "drop") hit.story.tasks.splice(hit.index, 1);
      else if (op.op === "reestimate") hit.story.tasks[hit.index]!.estimate = op.estimate;
      else if (op.op === "reorder") {
        const [task] = hit.story.tasks.splice(hit.index, 1);
        const at = op.before ? hit.story.tasks.findIndex((t) => t.id === op.before) : -1;
        hit.story.tasks.splice(at < 0 ? hit.story.tasks.length : at, 0, task!);
      } else {
        const base = hit.story.tasks[hit.index]!;
        const start = nextNumber();
        const created = op.into.map((piece, i) => ({
          ...base,
          id: `T-${String(start + i).padStart(3, "0")}`,
          title: piece.title,
          estimate: piece.estimate,
          depends_on: i ? [`T-${String(start + i - 1).padStart(3, "0")}`] : base.depends_on,
        }));
        hit.story.tasks.splice(hit.index, 1, ...created);
        notes.push(`${base.id} split into ${created.map((c) => c.id).join(", ")}`);
      }
    }
  }
  return { backlog: b, notes };
}
