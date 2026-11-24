// Adapted from deepseek-ai/dsh-superagent-prototype@8c32a9dc5d:src/core/stage.ts — the classification shape
// (one stage per item, the precedence table read top-to-bottom with the first matching row winning, plus a
// retry-eligibility predicate) is carried over; the stage set, field names and rules are AgileForge's TA §16.6.
// Upstream classified a Ticket by its Assignments/Reports/Attention/delivery; this classifies a Task by its
// scheduler facts. Same algorithm, same "exactly one stage" guarantee, our vocabulary.
export const STAGE_PRECEDENCE = [
  "needs_human_answer",
  "needs_human_review",
  "blocked",
  "working",
  "working_queued",
  "merging",
  "qa_testing",
  "done",
  "canceled",
] as const;
export type TaskStage = (typeof STAGE_PRECEDENCE)[number];

/** The facts the scheduler knows about a task; enough to place exactly one TA §16.6 stage. */
export interface TaskFacts {
  canceled?: boolean;
  /** QA has passed on the merged candidate. */
  done?: boolean;
  /** In the merge queue (§17). */
  merging?: boolean;
  /** Merged to a candidate, QA running. */
  qaTesting?: boolean;
  /** An agent is actively working the task. */
  working?: boolean;
  /** Ready to run but no slot/lease free yet. */
  queued?: boolean;
  /** A dependency, lease, contract or environment blocker. */
  blocker?: string | null;
  /** Waiting on the SME's answer to a raised question. */
  needsAnswer?: boolean;
  /** Waiting on the SME's review, and only because they asked to review this task. */
  needsReview?: boolean;
}

/**
 * Exactly one stage; higher rows win (TA §16.6). Mirrors upstream `ticketStage`'s ordered first-match structure:
 * canceled/done are terminal, then human-gated stages (a person must act), then blockers, then the running/queued
 * execution stages, then merge and QA. A `needs_human_review` only applies when the SME opted into reviewing this
 * task (upstream's "ready" report review row, gated on the person asking).
 */
export function computeStage(f: TaskFacts): TaskStage {
  if (f.canceled) return "canceled";
  if (f.done) return "done";
  if (f.needsAnswer) return "needs_human_answer";
  if (f.needsReview) return "needs_human_review";
  if (f.blocker) return "blocked";
  if (f.working) return "working";
  if (f.queued) return "working_queued";
  if (f.merging) return "merging";
  if (f.qaTesting) return "qa_testing";
  // Default to queued: a task with no facts is ready but unscheduled.
  return "working_queued";
}

/**
 * Retry eligibility, in the spirit of upstream `canRetry` (§16.6 "reopen on fail"): a task can be retried when a
 * person has acted on a blocked/failed task or it needs a fresh session — i.e. it is not terminal, not already
 * working, and is blocked or awaiting a human. Mirrors upstream's "an open ticket stalled on a person".
 */
export function canRetry(f: TaskFacts): boolean {
  if (f.canceled || f.done || f.working || f.merging || f.qaTesting) return false;
  return !!f.blocker || f.needsAnswer === true || f.needsReview === true;
}

export const isHumanGated = (s: TaskStage): boolean => s === "needs_human_answer" || s === "needs_human_review";
export const isTerminal = (s: TaskStage): boolean => s === "done" || s === "canceled";
export const isOpen = (s: TaskStage): boolean => !isTerminal(s);
/** Stages where an agent may be occupying a worker slot (§16.3 leases). */
export const holdsSlot = (s: TaskStage): boolean => s === "working" || s === "merging" || s === "qa_testing";
