// Task stages (P9-03, TA §16.6; adapted from dsh-superagent stage.ts): exactly one stage, first row wins.
import { expect, test } from "bun:test";
import {
  canRetry,
  computeStage,
  holdsSlot,
  isHumanGated,
  isTerminal,
  STAGE_PRECEDENCE,
  type TaskFacts,
} from "../src/index.ts";

const f = (over: Partial<TaskFacts> = {}): TaskFacts => over;

test("precedence: every higher row beats the lower ones", () => {
  // All flags on → the highest (canceled? no—) rows win in table order.
  expect(computeStage({ canceled: true, done: true, needsAnswer: true })).toBe("canceled");
  expect(computeStage({ done: true, needsAnswer: true, blocker: "x", working: true })).toBe("done");
  expect(computeStage({ needsAnswer: true, needsReview: true, blocker: "x" })).toBe("needs_human_answer");
  expect(computeStage({ needsReview: true, blocker: "x", working: true })).toBe("needs_human_review");
  expect(computeStage({ blocker: "lease held", working: true, merging: true })).toBe("blocked");
  expect(computeStage({ working: true, merging: true, qaTesting: true })).toBe("working");
  expect(computeStage({ queued: true, merging: true })).toBe("working_queued");
  expect(computeStage({ merging: true, qaTesting: true })).toBe("merging");
  expect(computeStage({ qaTesting: true })).toBe("qa_testing");
  expect(computeStage({})).toBe("working_queued");
});

test("computeStage returns only values from the precedence table", () => {
  for (const s of [
    {},
    { canceled: true },
    { done: true },
    { needsAnswer: true },
    { needsReview: true },
    { blocker: "dep" },
    { working: true },
    { merging: true },
    { qaTesting: true },
  ] as TaskFacts[])
    expect(STAGE_PRECEDENCE).toContain(computeStage(s));
});

test("needs_human_review only when opted in (no implicit review row)", () => {
  // A task with a ready report but the SME did not ask to review → falls to working/queued, not review.
  expect(computeStage({ working: true, needsReview: false })).toBe("working");
  expect(computeStage({ needsReview: true })).toBe("needs_human_review");
});

test("canRetry mirrors upstream: open + human/blocked, not terminal or already running", () => {
  expect(canRetry({ blocker: "env" })).toBe(true);
  expect(canRetry({ needsAnswer: true })).toBe(true);
  expect(canRetry({ needsReview: true })).toBe(true);
  expect(canRetry({ working: true, blocker: "x" })).toBe(false);
  expect(canRetry({ done: true, blocker: "x" })).toBe(false);
  expect(canRetry({ canceled: true })).toBe(false);
  expect(canRetry({ merging: true })).toBe(false);
  expect(canRetry({})).toBe(false); // plain queued is not a retry
});

test("helpers classify stages", () => {
  expect(isHumanGated("needs_human_answer")).toBe(true);
  expect(isHumanGated("working")).toBe(false);
  expect(isTerminal("done") && isTerminal("canceled")).toBe(true);
  expect(isTerminal("blocked")).toBe(false);
  expect(holdsSlot("merging") && holdsSlot("qa_testing") && holdsSlot("working")).toBe(true);
  expect(holdsSlot("working_queued")).toBe(false);
});
