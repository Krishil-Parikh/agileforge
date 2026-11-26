// Contract sync ceremony (TA §16.7 ceremony table: "Contract sync — when a parallel pair starts — Producer,
// consumers, Architect"; plan P10-06/P10-15). The producer proposes from inside its task (contract_propose); the
// consumer's task cannot start until the contract is agreed (parallel gate, §16.3), so the consumer is brought in
// for a short review run in `review` mode: contract_check against its worktree, then contract_accept — or a
// rejection with specifics, which bounces to the producer and, after 3 rounds, to the architect (contract-sync.ts).
// The review run may not write files (its allowed paths match nothing) and never commits.
import { addWorktree, INTEGRATED, revParse, worktreeDir } from "@agileforge/gitops";
import { assignTask } from "./a2a-ops.ts";
import type { ProjectRuntime } from "./hub.ts";
import type { AgentHost } from "./single-task.ts";
import { branchFor, type TaskCard, taskCardYaml } from "./task-card.ts";

/** Nothing matches this glob, so the worker's write gate refuses every edit during a contract review. */
export const NO_WRITES = ".team-memory/contracts/.review-only/**";

export interface ReviewTarget {
  id: string;
  name: string;
  version: number;
  ownerAgentId: string;
}

export async function runContractReview(
  rt: ProjectRuntime,
  host: AgentHost,
  o: { agentId: string; card: TaskCard; contract: ReviewTarget; signal?: AbortSignal },
): Promise<{ state: string; text: string }> {
  const repo = rt.project.repo_path;
  const wt = addWorktree(repo, worktreeDir(repo, o.agentId), branchFor(o.card), revParse(repo, INTEGRATED));
  const c = o.contract;
  rt.tx(() =>
    rt.emit({
      type: "meeting.started",
      agentId: o.agentId,
      payload: {
        meetingId: `contract-${c.name}-v${c.version}`,
        kind: "contract_sync",
        participants: [c.ownerAgentId, o.agentId],
      },
    }),
  );
  const worker = await host.ensureWorker(rt, o.agentId, { profile: "developer", displayName: o.agentId });
  const body = [
    `CONTRACT SYNC for ${o.card.id} (${o.card.title}): ${c.ownerAgentId} proposed ${c.name} v${c.version}.`,
    `Your task builds against it. Read .team-memory/contracts/${c.name}.md, run contract_check ${c.name} on your worktree,`,
    `then contract_accept ${c.name} if it works for your task — or contract_check with reject_note naming exactly what`,
    "must change. Do not edit files and do not commit: your task starts once the contract is agreed.",
  ].join("\n");
  const { outcome } = await assignTask(rt, {
    url: worker.url,
    token: worker.token,
    contextId: `contract-${c.name}`,
    ...(o.signal ? { signal: o.signal } : {}),
    message: {
      kind: "task_assign",
      from: "daemon",
      to: o.agentId,
      taskId: o.card.id,
      body,
      data: {
        taskId: o.card.id,
        title: `Contract sync: ${c.name} v${c.version}`,
        specYaml: `${taskCardYaml(o.card)}\n# contract sync: review ${c.name} v${c.version} (no edits)\n`,
        worktree: wt.path,
        branch: wt.branch ?? branchFor(o.card),
        allowedPaths: [NO_WRITES],
        acceptance: [`${c.name} is accepted, or rejected with specific required changes`],
        reqIds: o.card.req_ids,
        mode: "review",
        // The worker prompts with these instead of "implement … git_commit" (the body is for the A2A record).
        instructions: body,
      },
    },
  });
  rt.tx(() =>
    rt.emit({
      type: "meeting.ended",
      agentId: o.agentId,
      payload: { meetingId: `contract-${c.name}-v${c.version}`, summaryPath: `.team-memory/contracts/${c.name}.md` },
    }),
  );
  return { state: outcome.state, text: outcome.text };
}
