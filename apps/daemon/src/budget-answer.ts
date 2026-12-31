// A budget alarm pauses the agent itself, so the answer has to wake it: nothing else in the lifecycle would.
// Declining without a word keeps it paused (cancel or reassign its task on the board). Owner: apps/daemon.
import type { ApprovalRow } from "@agileforge/store";

export interface AgentControl {
  resumeAgent(projectId: string, agentId: string): Promise<boolean>;
  steer(projectId: string, agentId: string, text: string, followUp: boolean): Promise<boolean>;
}

export async function answerBudgetAlarm(control: AgentControl, row: ApprovalRow): Promise<void> {
  if (row.kind !== "budget_limit" || !row.agent_id) return;
  const said = (row.response_json ? JSON.parse(row.response_json) : {}) as { text?: string } | null;
  const text = said?.text?.trim();
  if (row.status === "rejected" && !text) return;
  if (text) await control.steer(row.project_id, row.agent_id, text, false);
  await control.resumeAgent(row.project_id, row.agent_id);
}
