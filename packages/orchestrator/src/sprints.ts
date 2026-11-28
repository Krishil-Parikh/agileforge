// SprintPlanning phase runner (plan P9-12; TA §16.2, §16.7): PRD → backlog (P9-01) → capacity plan (P9-04) →
// `sprint_plan` approval → persist the sprint row, task cards and `sprints/sprint-NN/plan.md`. After the
// approval resolves, the next advance() finalizes and moves to sprint_active.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Backlog,
  buildBacklog,
  flattenTasks,
  planSprint,
  type SprintHistory,
  type SprintPlan,
} from "@agileforge/agile";
import { getDoc } from "@agileforge/docs";
import type { LLMClient } from "@agileforge/llm";
import type { z } from "zod";
import { requestApproval } from "./approvals.ts";
import { ceremony } from "./ceremony.ts";
import { docsFs } from "./docs-phase.ts";
import type { ProjectRuntime } from "./hub.ts";
import type { PhaseOutcome, PhaseRunner } from "./lifecycle.ts";
import type { AgentHost } from "./single-task.ts";
import { taskCardYaml } from "./task-card.ts";
import type { TeamProposal } from "./team.ts";
import { readProjectInput, writeProjectInput } from "./team.ts";

export interface SprintDeps {
  llm: LLMClient;
  host: AgentHost;
  sprintDays?: number;
  /** Called when dispatched work settles / approvals resolve so the driver re-enters the phase runner. */
  onSettled?: (rt: ProjectRuntime) => void;
}

export const sprintPlanRow = (rt: ProjectRuntime, n: number) =>
  rt.store.get<{
    id: string;
    number: number;
    goal: string;
    status: string;
    started_at: number | null;
    base_integrated_sha: string;
  }>(
    "SELECT id, number, goal, status, started_at, base_integrated_sha FROM sprints WHERE project_id=$p AND number=$n",
    { p: rt.id, n },
  );

export function sprintHistory(rt: ProjectRuntime): SprintHistory {
  const rows = rt.store.all<{ number: number; done: number; total: number }>(
    `SELECT s.number AS number,
       SUM(CASE WHEN t.stage = 'done' THEN 1 ELSE 0 END) AS done, COUNT(t.id) AS total
     FROM sprints s JOIN tasks t ON t.sprint_id = s.id
     WHERE s.project_id = $p AND s.status = 'completed' GROUP BY s.number ORDER BY s.number`,
    { p: rt.id },
  );
  return rows.map((r) => ({ sprint: r.number, committed: Math.max(1, r.total), completed: r.done }));
}

function renderPlanMd(plan: SprintPlan, titles: Record<string, string>): string {
  return [
    `# Sprint ${plan.sprint} plan`,
    "",
    plan.goal,
    "",
    "| task | title | points |",
    "|---|---|---|",
    ...plan.taskIds.map((id) => `| ${id} | ${titles[id] ?? id} | - |`),
    "",
    `Capacity ${plan.capacity} pts (velocity-adjusted). Notes:`,
    ...(plan.notes.length ? plan.notes.map((n) => `- ${n}`) : ["- (none)"]),
    "",
  ].join("\n");
}

export function sprintPlanningRunner(deps: SprintDeps): PhaseRunner {
  return {
    phase: "sprint_planning",
    async run({ rt, signal }): Promise<PhaseOutcome> {
      const prd = getDoc(docsFs(rt), "PRD.md");
      if (!prd || !prd.includes("REQ-")) return { detail: "no approved PRD yet" };
      const number =
        (rt.store.get<{ m: number | null }>("SELECT MAX(number) AS m FROM sprints WHERE project_id=$p", { p: rt.id })
          ?.m ?? 0) + 1;

      const plan = readProjectInput<SprintPlan | null>(rt, "sprint_plan", null);
      // The NEWEST card for this sprint decides: after a rejected/skipped plan is re-proposed, the old card must not
      // keep answering (live run: approving the re-proposed Sprint 4 found the old skipped card first and re-planned).
      const approval = rt.repos.approvals
        .where({ project_id: rt.id, kind: "sprint_plan" })
        .filter((a) => (JSON.parse(a.payload_json) as { plan?: { sprint: number } }).plan?.sprint === number)
        .sort((a, b) => b.created_at - a.created_at || (b.id > a.id ? 1 : -1))[0];

      if (!plan) {
        // Backlog once, plan from capacity + velocity; then raise the approval card (DESIGN screen 11 edit keys in P9-15).
        let backlog = readProjectInput<Backlog | null>(rt, "backlog", null);
        if (!backlog) {
          const host = {
            render: ceremony,
            structured: async <S extends z.ZodTypeAny>(prompt: string, schema: S, purpose: string) => {
              const r = await deps.llm.structured(
                {
                  profile: "architect",
                  messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
                  maxOutputTokens: 4000,
                  ...(signal ? { signal } : {}),
                  attribution: { projectId: rt.id, agentId: "sm-01", purpose },
                },
                schema,
              );
              return r.value;
            },
          };
          const ruling = readProjectInput<{ decisions: { question: string; decision: string }[] }>(
            rt,
            "kickoff_ruling",
            { decisions: [] },
          );
          const wiz = readProjectInput<{ constraints?: string }>(rt, "wizard", {});
          backlog = await buildBacklog(host, {
            projectName: rt.project.name,
            prd,
            decisions: ruling.decisions.map((d) => `${d.question} → ${d.decision}`).join("\n"),
            constraints: wiz.constraints ?? "",
            lanes: Object.keys(
              (readProjectInput<TeamProposal | null>(rt, "team_proposal", null) ?? ({} as TeamProposal)).roster.lanes ??
                {},
            ).join(", "),
          });
          writeProjectInput(rt, "backlog", backlog);
        }
        const roster = readProjectInput<TeamProposal | null>(rt, "team_proposal", null);
        const developers = roster?.roster.developers ?? 1;
        const rows = rt.repos.tasks.where({ project_id: rt.id });
        const done = rows.filter((x) => ["done", "canceled"].includes(x.stage)).map((x) => x.id);
        const carried = rows.filter((x) => !["done", "canceled"].includes(x.stage)).map((x) => x.id);
        const next = planSprint({
          sprint: number,
          tasks: backlog.epics ? flattenTasks(backlog) : [],
          developers,
          history: sprintHistory(rt),
          done,
          ...(carried.length ? { carried } : {}),
        });
        writeProjectInput(rt, "sprint_plan", next);
        requestApproval(rt, {
          kind: "sprint_plan",
          title: `Sprint ${number} plan (${next.points}/${next.capacity} pts, ${next.taskIds.length} tasks)`,
          payload: {
            why: next.goal,
            plan: next,
            dedupeKey: `sprint-${number}`,
            options: [
              { id: "approve", label: "Approve" },
              { id: "edit", label: "Edit on the board" },
            ],
          },
          agentId: null,
        });
        deps.onSettled?.(rt);
        return { detail: `sprint ${number} proposed — awaiting sprint_plan approval` };
      }

      if (!approval || approval.status === "pending") return { detail: "awaiting sprint_plan approval" };
      if (approval.status === "rejected" || approval.status === "skipped") {
        writeProjectInput(rt, "sprint_plan", null);
        return { detail: "plan rejected — replanning on next advance" };
      }

      // Approved: materialize the sprint.
      const backlogRaw = readProjectInput<Backlog | null>(rt, "backlog", null);
      const byId = new Map((backlogRaw ? flattenTasks(backlogRaw) : []).map((t) => [t.id, t]));
      const sprintId = `spr-${String(number).padStart(2, "0")}`;
      rt.tx(() => {
        if (!rt.repos.sprints.get(sprintId))
          rt.repos.sprints.insert({
            id: sprintId,
            project_id: rt.id,
            number,
            goal: plan.goal,
            status: "planned",
            base_integrated_sha: "",
            final_integrated_sha: null,
            started_at: null,
            completed_at: null,
          });
        for (const id of plan.taskIds) {
          const card = byId.get(id);
          if (!card || rt.repos.tasks.get(id)) continue;
          rt.repos.tasks.insert({
            id,
            project_id: rt.id,
            sprint_id: sprintId,
            title: card.title,
            spec_yaml: taskCardYaml(card),
            lane: card.lane,
            stage: "working_queued",
            assigned_agent_id: null,
            branch: null,
            merge_sha: null,
            attempts: 0,
            created_at: Date.now(),
            updated_at: Date.now(),
          });
        }
      });
      const titles = Object.fromEntries(plan.taskIds.map((id) => [id, byId.get(id)?.title ?? id]));
      const planPath = join(
        rt.project.repo_path,
        ".team-memory",
        "sprints",
        `sprint-${String(number).padStart(2, "0")}`,
        "plan.md",
      );
      if (!existsSync(planPath)) {
        mkdirSync(join(planPath, ".."), { recursive: true });
        writeFileSync(planPath, renderPlanMd(plan, titles), "utf8");
      }

      writeProjectInput(rt, "sprint_plan", null); // consumed; the next pass re-proposes for the next number
      return { next: "sprint_active", detail: `sprint ${number} approved: ${plan.taskIds.length} tasks` };
    },
  };
}
