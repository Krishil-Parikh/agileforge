// Read API for the web control plane: what the wizard was given, whether the lifecycle was started, every sprint with
// its progress, the backlog and the plan waiting for approval, and the skills agents can load. Owner: apps/daemon.
import { type Backlog, flattenTasks } from "@agileforge/agile";
import { loadSkills, readSkillBody, skillRoots } from "@agileforge/memory";
import { type ProjectHub, readProjectInput } from "@agileforge/orchestrator";
import { NotFoundError } from "@agileforge/shared";
import type { SprintRow } from "@agileforge/store";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

export function overviewRoutes(r: HttpRouter, deps: { hub: ProjectHub }): void {
  r.get("/projects/:id/overview", (_q, p) => {
    const rt = deps.hub.get(p.id!);
    const tasks = rt.repos.tasks.where({ project_id: rt.id });
    const backlog = readProjectInput<Backlog | null>(rt, "backlog", null);
    const known = new Set(tasks.map((t) => t.id));
    return json({
      started: readProjectInput<unknown>(rt, "started", false) === true,
      wizard: readProjectInput<unknown>(rt, "wizard", null),
      createdAt: rt.project.created_at,
      agreements: readProjectInput<string | null>(rt, "team_agreements", null),
      sprintPlan: readProjectInput<unknown>(rt, "sprint_plan", null),
      sprints: rt.store
        .all<SprintRow>("SELECT * FROM sprints WHERE project_id=$p ORDER BY number", { p: rt.id })
        .map((s) => {
          const mine = tasks.filter((t) => t.sprint_id === s.id && t.stage !== "canceled");
          return {
            id: s.id,
            number: s.number,
            goal: s.goal,
            status: s.status,
            startedAt: s.started_at,
            completedAt: s.completed_at,
            tasks: mine.length,
            done: mine.filter((t) => t.stage === "done").length,
          };
        }),
      backlog: (backlog?.epics ? flattenTasks(backlog) : []).map((t) => ({
        id: t.id,
        title: t.title,
        lane: t.lane,
        reqIds: t.req_ids,
        dependsOn: t.depends_on,
        estimate: t.estimate,
        scheduled: known.has(t.id),
      })),
    });
  });

  const skills = () => loadSkills(skillRoots()).skills;

  r.get("/skills", () =>
    json(skills().map((s) => ({ name: s.name, description: s.description, stackTags: s.stackTags }))),
  );
  r.get("/skills/:name", (_q, p) => {
    const s = skills().find((x) => x.name === p.name);
    if (!s) throw new NotFoundError("skill", p.name!);
    return json({ name: s.name, description: s.description, stackTags: s.stackTags, body: readSkillBody(s) });
  });
}
