// TeamForming phase runner (plan P8-18/19; TA §14, DESIGN §6.5): complexity from measured signals (P8-07),
// roster rules + lane/skill assignment (P8-08), and a human gate: the proposal waits in project_inputs until
// the SME approves it on the Team roster screen (+/−/e edits are replayed deterministically). Seats are upserted
// as agent rows so existing views render the team. Idempotent: a re-run never recomputes or re-proposes.
import { join } from "node:path";
import { loadSkills, SKILLS_DIR } from "@agileforge/memory";
import { type Complexity, computeComplexity } from "./complexity.ts";
import type { ProjectRuntime } from "./hub.ts";
import { ingestReport } from "./ingesting.ts";
import type { PhaseOutcome, PhaseRunner } from "./lifecycle.ts";
import { proposeRoster, type Roster, statedTags } from "./roster.ts";
import { ensureDeveloper } from "./single-task.ts";

export interface TeamFormingOptions {
  llm?: Parameters<typeof computeComplexity>[0]["llm"];
  /** Test override for the starter skills directory. */
  skillsDir?: string;
  /** Skip the human gate (headless evals / CI). */
  autoApprove?: boolean;
}

export type TeamEdit =
  | { action: "add_developer" }
  | { action: "remove_developer" }
  | { action: "set_seat"; id: string; lane?: string; skills?: string[]; modelProfile?: string };

/** Persisted team proposal (DESIGN §6.5): score, roster, approval state, human overrides. */
export interface TeamProposal {
  complexity: Complexity;
  roster: Roster;
  approved: boolean;
  edits: TeamEdit[];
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

/** Replay human edits on a fresh proposal: +/− developers, per-seat lane/skills/model profile. */
export function applyEdits(base: Roster, edits: TeamEdit[] = []): Roster {
  const roster: Roster = JSON.parse(JSON.stringify(base));
  for (const e of edits) {
    if (e.action === "add_developer") {
      const n = roster.seats.filter((s) => s.role === "developer").length + 1;
      const id = `dev-fs-${String(n).padStart(2, "0")}`;
      if (!roster.seats.some((s) => s.id === id))
        roster.seats.push({
          id,
          role: "developer",
          profile: "dev",
          displayName: `Dev ${n}`,
          modelProfile: "dev",
          lane: "fullstack",
          skills: [],
        });
      const before = roster.developers;
      roster.developers = roster.seats.filter((s) => s.role === "developer").length;
      // An uncapped team grows its parallelism with the new developer; a coupling-lowered cap stays lowered.
      if (roster.maxParallel >= before) roster.maxParallel = roster.developers;
    } else if (e.action === "remove_developer") {
      const devs = roster.seats.filter((s) => s.role === "developer");
      if (devs.length <= 1) continue;
      roster.seats = roster.seats.filter((s) => s.id !== devs[devs.length - 1]!.id);
      roster.developers = roster.seats.filter((s) => s.role === "developer").length;
      roster.maxParallel = Math.min(roster.maxParallel, roster.developers);
    } else {
      const seat = roster.seats.find((s) => s.id === e.id);
      if (!seat) continue;
      if (e.lane !== undefined) seat.lane = e.lane;
      if (e.skills !== undefined) seat.skills = e.skills;
      if (e.modelProfile !== undefined) seat.modelProfile = e.modelProfile;
    }
  }
  return roster;
}

/** In-flight proposal computations, one per project: concurrent callers share it (the LLM step can take minutes). */
const inflight = new Map<string, Promise<TeamProposal>>();

/**
 * Compute + propose once; afterwards serve the stored proposal so edits/approvals survive re-runs. Concurrent calls
 * (the lifecycle runner and GET /team) share one computation, and a proposal stored while it ran wins — so an SME
 * approval made meanwhile is never overwritten by a slower, unapproved computation.
 */
export async function proposeTeam(rt: ProjectRuntime, opts: TeamFormingOptions = {}): Promise<TeamProposal> {
  const prev = readProjectInput<TeamProposal | null>(rt, "team_proposal", null);
  if (prev) return prev;
  const running = inflight.get(rt.id);
  if (running) return running;
  const p = computeProposal(rt, opts).finally(() => inflight.delete(rt.id));
  inflight.set(rt.id, p);
  return p;
}

async function computeProposal(rt: ProjectRuntime, opts: TeamFormingOptions): Promise<TeamProposal> {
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
  const base = proposeRoster({
    complexity,
    tags: report?.stack.tags.length ? report.stack.tags : statedTags(rt.project.problem_statement),
    lanes: report?.stack.lanes ?? {},
    skills,
    ...(wiz.maxDevelopers ? { developers: wiz.maxDevelopers } : {}),
  });
  const proposal: TeamProposal = { complexity, roster: base, approved: !!opts.autoApprove, edits: [] };
  // First writer wins: someone may have stored (and approved) a proposal while the LLM step ran.
  const stored = readProjectInput<TeamProposal | null>(rt, "team_proposal", null);
  if (stored) return stored;
  writeProjectInput(rt, "team_proposal", proposal);
  return proposal;
}

export function teamFormingRunner(opts: TeamFormingOptions = {}): PhaseRunner {
  return {
    phase: "team_forming",
    async run({ rt, signal }): Promise<PhaseOutcome> {
      if (signal.aborted) return { detail: "aborted" };
      const proposal = await proposeTeam(rt, opts);
      syncSeats(rt, proposal.roster);
      if (!proposal.approved) {
        rt.emit({
          type: "project.waiting",
          payload: {
            reason: `approve the proposed team (${proposal.roster.seats.length} agents)`,
            hint: `press T in the app, or run: virtualpod team ${rt.project.name} approve`,
          },
        });
        return {
          detail: `roster of ${proposal.roster.seats.length} proposed (score ${proposal.complexity.score}/10) — awaiting SME approval`,
        };
      }
      return { next: "kickoff", detail: `team of ${proposal.roster.seats.length} approved` };
    },
  };
}

/** Upsert an agent row per seat so existing views/TUI render the team; idempotent, never deletes history. */
export function syncSeats(rt: ProjectRuntime, roster: Roster): void {
  for (const seat of roster.seats) {
    if (rt.repos.agents.get(seat.id)) continue;
    ensureDeveloper(rt, seat.id, seat.lane, seat.role, seat.displayName);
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
