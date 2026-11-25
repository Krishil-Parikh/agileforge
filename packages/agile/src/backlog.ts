// Backlog (plan P9-01; TA §16.1): the Scrum Master turns the PRD into epics → stories → task cards.
// Task cards validate against the same shape the orchestrator persists (`orchestrator/task-card.ts` keeps the
// YAML round-trip; the schema lives here so `agile` stays the owner of agile structures — dependency direction
// TA §6.3 is orchestrator → agile, never the reverse). The author is injected (structured output), the REQ
// coverage check uses the PRD parser from @agileforge/docs, and one repair retry lists the exact violations.

import { extractReqIds } from "@agileforge/docs";
import { z } from "zod";

export const LaneSchema = z.enum(["frontend", "backend", "data", "infra", "fullstack", "qa"]);
export const TaskSchema = z.object({
  id: z.string().regex(/^T-\d{3}$/, "task ids look like T-014"),
  title: z.string().min(3),
  req_ids: z.array(z.string()).default([]),
  lane: LaneSchema.default("fullstack"),
  depends_on: z.array(z.string()).default([]),
  contracts: z.array(z.string()).default([]),
  allowed_paths: z.array(z.string()).min(1, "a task must name the paths it may touch"),
  acceptance: z.array(z.string()).min(1, "a task needs observable acceptance criteria"),
  estimate: z.enum(["XS", "S", "M", "L", "XL"]).default("M"),
  test_command: z.string().optional(),
});
export type TaskCard = z.infer<typeof TaskSchema>;

export const StorySchema = z.object({
  id: z.string().regex(/^S-\d+$/),
  title: z.string().min(3),
  req_ids: z.array(z.string()).default([]),
  tasks: z.array(TaskSchema).min(1),
});
export const EpicSchema = z.object({
  id: z.string().regex(/^E-\d+$/),
  title: z.string().min(3),
  stories: z.array(StorySchema).min(1),
});
export const BacklogSchema = z.object({ epics: z.array(EpicSchema).min(1) });
export type Backlog = z.infer<typeof BacklogSchema>;

export interface BacklogHost {
  structured<S extends z.ZodTypeAny>(prompt: string, schema: S, purpose: string): Promise<z.infer<S>>;
  render(name: string, vars: Record<string, string>): string;
}

/** Attach the flattened task list so consumers don't re-walk the tree. */
export interface BacklogWithTasks extends Backlog {
  tasks(): TaskCard[];
}

export const flattenTasks = (b: Backlog): TaskCard[] => b.epics.flatMap((e) => e.stories.flatMap((s) => s.tasks));

/** Every structural problem with a generated backlog, as repair instructions for the retry pass. */
export function validateBacklog(backlog: Backlog, prd: string): string[] {
  const problems: string[] = [];
  const tasks = flattenTasks(backlog);
  const ids = new Set<string>();
  for (const t of tasks) {
    if (ids.has(t.id)) problems.push(`duplicate task id ${t.id}`);
    ids.add(t.id);
    for (const d of t.depends_on)
      if (!tasks.some((x) => x.id === d && x !== t)) problems.push(`${t.id} depends_on unknown task ${d}`);
  }
  const covered = new Set(tasks.flatMap((t) => t.req_ids.map((r) => r.toUpperCase())));
  for (const req of extractReqIds(prd)) if (!covered.has(req)) problems.push(`${req} is not covered by any task`);
  return [...new Set(problems)];
}

export async function buildBacklog(
  host: BacklogHost,
  o: {
    projectName: string;
    prd: string;
    decisions: string;
    constraints: string;
    lanes: string;
  },
): Promise<BacklogWithTasks> {
  const vars = {
    "project.name": o.projectName,
    prd: o.prd,
    decisions: o.decisions,
    constraints: o.constraints,
    lanes: o.lanes,
  };
  const base = host.render("backlog", vars);
  const first = await host.structured(base, BacklogSchema, "backlog");
  const wrapped = withTasks(first);
  let problems = validateBacklog(wrapped, o.prd);
  if (problems.length) {
    const repair =
      `${base}\n\nYour first attempt failed validation:\n- ${problems.join("\n- ")}\n` +
      "Fix every problem (add covering tasks, correct ids/dependencies, keep REQ ids stable) and return the complete backlog.";
    const second = withTasks(await host.structured(repair, BacklogSchema, "backlog:repair"));
    problems = validateBacklog(second, o.prd);
    if (problems.length) throw new Error(`backlog still invalid after repair: ${problems.join("; ")}`);
    return second;
  }
  return wrapped;
}

function withTasks(b: Backlog): BacklogWithTasks {
  const obj = b as BacklogWithTasks;
  obj.tasks = () => flattenTasks(b);
  return obj;
}
