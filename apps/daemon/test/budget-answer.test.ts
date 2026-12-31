// The answer to a budget alarm reaches the paused agent (live run: an approved alarm left the developer asleep).
import { expect, test } from "bun:test";
import type { ApprovalRow } from "@agileforge/store";
import { answerBudgetAlarm } from "../src/budget-answer.ts";

async function calls(over: Partial<ApprovalRow>): Promise<string[]> {
  const log: string[] = [];
  const row = { project_id: "p", agent_id: "dev-01", kind: "budget_limit", status: "approved", response_json: null };
  await answerBudgetAlarm(
    {
      resumeAgent: async (_p, a) => log.push(`resume ${a}`) > 0,
      steer: async (_p, a, text) => log.push(`steer ${a}: ${text}`) > 0,
    },
    { ...row, ...over } as ApprovalRow,
  );
  return log;
}

test("approval wakes the agent; direction comes first; a bare no keeps it paused", async () => {
  expect(await calls({})).toEqual(["resume dev-01"]);
  expect(await calls({ status: "rejected", response_json: '{"text":"use argparse"}' })).toEqual([
    "steer dev-01: use argparse",
    "resume dev-01",
  ]);
  expect(await calls({ status: "rejected" })).toEqual([]);
  expect(await calls({ kind: "sprint_plan" })).toEqual([]);
});
