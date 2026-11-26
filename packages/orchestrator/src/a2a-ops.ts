// A2A ops for task assignment (TA §18.2; plan P10-09). One place turns the protocol's task states into team
// workflow:
//   - every assignment is recorded as an `a2a_tasks` row (daemon → agent, its contextId and state);
//   - INPUT_REQUIRED becomes an approval in the TUI (`custom_guidance`, or `budget_limit` when the agent ran out
//     of budget); AUTH_REQUIRED becomes a `privileged_shell` approval;
//   - once the human answers, the work continues as a NEW task whose `referenceTaskIds` point at the one that
//     stopped ("Revision after completion"), so the audit chain is visible in a2a_tasks;
//   - a stream that drops mid-task is re-attached with SubscribeToTask inside `sendTask`.
import { type SendTaskOptions, sendTask, type TaskOutcome, type TeamMessage } from "@agileforge/a2a";
import type { ApprovalKind } from "@agileforge/policy";
import { requestApproval, waitForApproval } from "./approvals.ts";
import type { ProjectRuntime } from "./hub.ts";

/** How many times one assignment may go back to the human before it is left blocked. */
export const MAX_HUMAN_ROUNDS = 3;

export type Send = (o: SendTaskOptions) => Promise<TaskOutcome>;

export interface AssignOptions {
  url: string;
  token?: string;
  contextId: string;
  message: TeamMessage;
  signal?: AbortSignal;
  onProgress?: SendTaskOptions["onProgress"];
  /** Injected for tests; defaults to the real A2A client. */
  send?: Send;
}

export interface AssignResult {
  outcome: TaskOutcome;
  /** Every A2A task id in the chain, oldest first. */
  chain: string[];
  /** Approval ids raised on the way. */
  approvals: string[];
}

function approvalFor(o: TaskOutcome): { kind: ApprovalKind; why: string } | null {
  if (o.state === "auth_required")
    return { kind: "privileged_shell", why: "The agent needs permission for a privileged action." };
  if (o.state !== "input_required") return null;
  if (o.data?.stopReason === "budget")
    return { kind: "budget_limit", why: "The agent stopped at its budget limit. Raise it or give direction." };
  return { kind: "custom_guidance", why: "The agent stopped and needs your input to continue." };
}

function record(rt: ProjectRuntime, id: string, o: AssignOptions, refs: string[], state: string): void {
  const now = Date.now();
  const msg = { kind: o.message.kind, from: o.message.from, to: o.message.to, body: o.message.body.slice(0, 2000) };
  rt.tx(() => {
    const row = rt.repos.a2aTasks.get(id);
    if (row) rt.repos.a2aTasks.update(id, { state, updated_at: now });
    else
      rt.repos.a2aTasks.insert({
        task_id: id,
        project_id: rt.id,
        context_id: o.contextId,
        sender: o.message.from,
        receiver: o.message.to,
        state,
        messages_json: JSON.stringify([msg]),
        artifacts_json: "[]",
        reference_task_ids_json: JSON.stringify(refs),
        created_at: now,
        updated_at: now,
      });
  });
}

/** Sends one assignment and carries it through any human round-trips until it ends or the human says no. */
export async function assignTask(rt: ProjectRuntime, o: AssignOptions): Promise<AssignResult> {
  const send = o.send ?? sendTask;
  const chain: string[] = [];
  const approvals: string[] = [];
  let message = o.message;
  for (let round = 0; ; round++) {
    const refs = chain.length ? [chain.at(-1)!] : [];
    const cur: AssignOptions = { ...o, message };
    const outcome = await send({
      url: o.url,
      ...(o.token ? { token: o.token } : {}),
      contextId: o.contextId,
      message,
      ...(refs.length ? { referenceTaskIds: refs } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.onProgress ? { onProgress: o.onProgress } : {}),
      onTaskId: (id) => record(rt, id, cur, refs, "working"),
    });
    if (outcome.taskId) {
      record(rt, outcome.taskId, cur, refs, outcome.state);
      chain.push(outcome.taskId);
    }
    const ask = approvalFor(outcome);
    if (!ask || round >= MAX_HUMAN_ROUNDS || o.signal?.aborted) return { outcome, chain, approvals };

    const taskId = message.taskId;
    const row = requestApproval(rt, {
      kind: ask.kind,
      title: `${message.to}${taskId ? ` on ${taskId}` : ""}: ${outcome.text.split("\n")[0]!.slice(0, 120)}`,
      payload: {
        why: ask.why,
        ...(typeof outcome.data?.command === "string" ? { command: outcome.data.command } : {}),
        ...(taskId ? { taskId } : {}),
        evidence: [`a2a:${outcome.taskId}`],
        agentText: outcome.text.slice(0, 4000),
      },
      // Only a real agent row may own the card (FK); anything else is a project-level approval.
      agentId: rt.repos.agents.get(message.to) ? message.to : null,
      dedupeKey: `a2a:${outcome.taskId}`,
    });
    approvals.push(row.id);
    const decision = await waitForApproval(rt, row.id, o.signal);
    if (decision.status !== "approved") {
      return {
        outcome: { ...outcome, state: "failed", text: `human declined (${decision.status}): ${outcome.text}` },
        chain,
        approvals,
      };
    }
    const r = (decision.response ?? {}) as { text?: string; guidance?: string; note?: string };
    const guidance = r.text ?? r.guidance ?? r.note ?? "Approved. Continue.";
    message = {
      ...o.message,
      body: `${o.message.body}\n\nSME answer (${ask.kind}): ${guidance}`,
      data: { ...(o.message.data ?? {}), humanAnswer: { kind: ask.kind, approved: true, guidance } },
    };
  }
}
