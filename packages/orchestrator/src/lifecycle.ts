// Project lifecycle state machine (TA §11). Every transition is one transaction; transitions marked 📍 in the TA
// take a checkpoint. Phase runners are idempotent: after a crash the current phase's runner is simply run again.
import type { ProjectPhase } from "@agileforge/store";
import type { ProjectRuntime } from "./hub.ts";

export const TRANSITIONS: Record<ProjectPhase, ProjectPhase[]> = {
  initializing: ["preflight"],
  preflight: ["ingesting", "preflight"],
  ingesting: ["team_forming"],
  team_forming: ["kickoff"],
  kickoff: ["docs_draft"],
  docs_draft: ["sme_review"],
  sme_review: ["docs_draft", "sprint_planning"],
  sprint_planning: ["sprint_active"],
  sprint_active: ["sprint_active", "sprint_review"],
  sprint_review: ["retro"],
  retro: ["sprint_planning", "verifying"],
  verifying: ["sprint_planning", "completed"],
  completed: [],
};

/** Checkpoint kind taken when entering a phase (TA §11 📍 and §24.3 list). */
export const CHECKPOINT_ON_ENTER: Partial<Record<ProjectPhase, { kind: string; label: string }>> = {
  preflight: { kind: "project_start", label: "Project start" },
  team_forming: { kind: "post_ingestion", label: "After ingestion" },
  docs_draft: { kind: "post_kickoff_debate", label: "After kickoff debate" },
  sprint_planning: { kind: "sme_docs_approved", label: "Docs approved" },
  sprint_active: { kind: "sprint_start", label: "Sprint start" },
  retro: { kind: "sprint_review", label: "Sprint review" },
  verifying: { kind: "pre_verification", label: "Pre-verification" },
  completed: { kind: "completed", label: "Completed" },
};

export class TransitionError extends Error {}

export function canTransition(from: ProjectPhase, to: ProjectPhase): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Moves the project to `to` (validated) and emits project.phase_changed. Returns the checkpoint to take, if any. */
export function transition(rt: ProjectRuntime, to: ProjectPhase): { kind: string; label: string } | undefined {
  const from = rt.project.phase;
  if (from === to && !TRANSITIONS[from].includes(to)) return undefined;
  if (!canTransition(from, to)) throw new TransitionError(`illegal transition ${from} → ${to}`);
  rt.tx(() => {
    rt.repos.projects.update(rt.id, { phase: to, updated_at: Date.now() });
    rt.emit({ type: "project.phase_changed", payload: { from, to } });
  });
  return from === to ? undefined : CHECKPOINT_ON_ENTER[to];
}

export interface PhaseContext {
  rt: ProjectRuntime;
  signal: AbortSignal;
}

export interface PhaseOutcome {
  /** Next phase, or undefined to stay (waiting for a human / external event). */
  next?: ProjectPhase;
  detail?: string;
}

/** TA §11: one runner per phase, same shape everywhere. `run` must be idempotent. */
export interface PhaseRunner {
  phase: ProjectPhase;
  run(ctx: PhaseContext): Promise<PhaseOutcome>;
  pause?(ctx: PhaseContext): Promise<void>;
}
