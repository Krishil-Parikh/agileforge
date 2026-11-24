// TeamForming phase runner (plan P8-18; TA §14): complexity from measured signals (P8-07), roster rules +
// lane/skill assignment (P8-08), seats persisted as agent rows so the TUI Team roster screen (P8-19) can show
// them, and the proposal kept in project_inputs for the human approve/+/-/e controls.
import { join } from "node:path";
import { loadSkills, SKILLS_DIR } from "@agileforge/memory";
import { computeComplexity } from "./complexity.ts";
import type { ProjectRuntime } from "./hub.ts";
import { ingestReport } from "./ingesting.ts";
import type { PhaseOutcome, PhaseRunner } from "./lifecycle.ts";
import { proposeRoster, type Roster } from "./roster.ts";
import { ensureDeveloper } from "./single-task.ts";

export interface TeamFormingOptions {
  llm?: Parameters<typeof computeComplexity>[0]["llm"];
  /** Test override for the starter skills directory. */
  skillsDir?: string;
}

export function readProjectInput<T>(rt: ProjectRuntime, key: string, fallback: T): T {
  const row = rt.store.get<{ value_json: string }>("SELECT value_json FROM project_inputs WHERE key=$k", { k: key });
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

export function writeProjectInput(rt: ProjectRuntime, key: string, value: unknown): void {
  rt.tx(() =>
    rt.store.run("INSERT OR REPLACE INTO project_inputs (key, value_json) VALUES ($k, $v)", {
      k: key,
      v: JSON.stringify(value),
    }),
  );
}

export function teamFormingRunner(opts: TeamFormingOptions = {}): PhaseRunner {
  return {
    phase: "team_forming",
    async run({ rt, signal }): Promise<PhaseOutcome> {
      if (signal.aborted) return { detail: "aborted" };
      const wiz = readProjectInput<{ constraints?: string; maxDevelopers?: number }>(rt, "wizard", {});
      const report = ingestReport(rt);
      const complexity = await computeComplexity({
        repo: rt.project.repo_path,
        problem: rt.project.problem_statement,
        report,
        graphFile: join(rt.project.repo_path, ".team-memory", "graph", "graph.json"),
        ...(opts.llm ? { llm: opts.llm } : {}),
        projectId: rt.id,
      });
      const skills = loadSkills([opts.skillsDir ?? SKILLS_DIR]).skills.map((s) => ({
        name: s.name,
        stackTags: s.stackTags,
      }));
      const roster = proposeRoster({
        complexity,
        tags: report?.stack.tags ?? [],
        lanes: report?.stack.lanes ?? {},
        skills,
        ...(wiz.maxDevelopers ? { developers: wiz.maxDevelopers } : {}),
      });
      writeProjectInput(rt, "complexity", complexity);
      writeProjectInput(rt, "roster", roster);
      syncSeats(rt, roster);
      return { next: "kickoff", detail: `team of ${roster.seats.length} scored ${complexity.score}/10` };
    },
  };
}

/** Upsert an agent row per seat so existing views/TUI render the team; idempotent, never deletes history. */
export function syncSeats(rt: ProjectRuntime, roster: Roster): void {
  for (const seat of roster.seats) {
    if (rt.repos.agents.get(seat.id)) continue;
    ensureDeveloper(rt, seat.id, seat.lane);
    rt.tx(() =>
      rt.repos.agents.update(seat.id, {
        role: seat.role,
        display_name: seat.displayName,
        model_profile: seat.modelProfile,
        skills_json: JSON.stringify(seat.skills),
      }),
    );
  }
}
