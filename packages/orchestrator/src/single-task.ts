// M1 runner: one developer agent takes one task card end to end (TA §28 M1):
// worktree from integrated HEAD → dispatch over A2A → developer edits/tests/commits → integrator merges → done.
// Sprint planning, the DAG and parallel lanes come in P9/P10 and reuse these steps.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { TaskOutcome } from "@agileforge/a2a";
import {
  addWorktree,
  continueIntegration,
  formatConflictReport,
  INTEGRATED,
  type IntegrationState,
  isRebasing,
  normaliseRepo,
  rebaseOnto,
  revParse,
  startIntegration,
  tryRevParse,
  worktreeDir,
} from "@agileforge/gitops";
import { LeaseManager } from "@agileforge/scheduler";
import type { AgentRole, TaskStage } from "@agileforge/store";
import { assignTask } from "./a2a-ops.ts";
import type { ProjectRuntime } from "./hub.ts";
import { requestMerge } from "./integrator.ts";
import { agentPaths } from "./paths.ts";
import { branchFor, type TaskCard, TEST_GLOBS, taskCardYaml, writablePaths } from "./task-card.ts";
import { classifyFailureByRules } from "./utility.ts";

/** Spawns/locates the worker process for an agent; implemented by the daemon's supervisor. */
export interface AgentHost {
  ensureWorker(
    rt: ProjectRuntime,
    agentId: string,
    opts: { profile: string; displayName: string },
  ): Promise<{ url: string; token: string }>;
}

export function setStage(rt: ProjectRuntime, taskId: string, to: TaskStage, reason?: string): void {
  rt.tx(() => {
    const t = rt.repos.tasks.require(taskId);
    if (t.stage === to) return;
    rt.repos.tasks.update(taskId, { stage: to, updated_at: Date.now() });
    rt.emit({ type: "task.stage_changed", taskId, payload: { from: t.stage, to, ...(reason ? { reason } : {}) } });
  });
}

/** Ensures the project repo exists with an `integrated` branch (ingestion does this in P7; M1 may run first). */
export function ensureRepo(rt: ProjectRuntime): string {
  const p = rt.project;
  // In place, the folder can be a repository already (even one without commits) that has no `integrated` branch yet.
  if (!existsSync(`${p.repo_path}/.git`) || !tryRevParse(p.repo_path, INTEGRATED)) {
    normaliseRepo(
      p.source_type === "github_url"
        ? { type: "github_url", url: p.source_uri! }
        : p.source_type === "local_dir"
          ? { type: "local_dir", path: p.source_uri!, mode: p.workspace_mode }
          : { type: "greenfield" },
      p.repo_path,
    );
  }
  return p.repo_path;
}

export function ensureDeveloper(
  rt: ProjectRuntime,
  agentId = "dev-01",
  lane: string | null = null,
  role: AgentRole = "developer",
  displayName: string = agentId === "dev-01" ? "Dev" : agentId,
): void {
  if (rt.repos.agents.get(agentId)) return;
  const paths = agentPaths(rt.id, agentId);
  rt.tx(() => {
    rt.repos.agents.insert({
      id: agentId,
      project_id: rt.id,
      role,
      display_name: displayName,
      lane,
      skills_json: "[]",
      model_profile: "dev",
      mode: "development",
      status: "idle",
      a2a_endpoint: null,
      worktree_path: worktreeDir(rt.project.repo_path, agentId),
      session_file: paths.session,
      session_leaf_id: null,
      tokens_in: 0,
      tokens_cached: 0,
      tokens_out: 0,
      cost_usd: 0,
    });
    rt.emit({ type: "agent.spawned", agentId, payload: { role, displayName } });
  });
}

export interface SingleTaskResult {
  taskId: string;
  stage: TaskStage;
  outcome?: TaskOutcome;
  mergeSha?: string;
  detail: string;
}

export async function runSingleTask(
  rt: ProjectRuntime,
  card: TaskCard,
  host: AgentHost,
  opts: { agentId?: string; maxAttempts?: number; signal?: AbortSignal } = {},
): Promise<SingleTaskResult> {
  const agentId = opts.agentId ?? "dev-01";
  const repo = ensureRepo(rt);
  ensureDeveloper(rt, agentId, card.lane);
  const now = Date.now();
  if (!rt.repos.tasks.get(card.id)) {
    rt.tx(() => {
      rt.repos.tasks.insert({
        id: card.id,
        project_id: rt.id,
        sprint_id: null,
        title: card.title,
        spec_yaml: taskCardYaml(card),
        lane: card.lane,
        stage: "working_queued",
        assigned_agent_id: agentId,
        branch: branchFor(card),
        merge_sha: null,
        attempts: 0,
        created_at: now,
        updated_at: now,
      });
      for (const d of card.depends_on) if (rt.repos.tasks.get(d)) rt.repos.addDep(card.id, d);
    });
  }
  const branch = branchFor(card);
  const maxAttempts = opts.maxAttempts ?? 2;
  let feedback = "";
  // Integration mode (P10-13; TA §17.2): set when the branch is mid-rebase with conflicts for the agent to resolve.
  let mode: "integration" | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const base = revParse(repo, INTEGRATED);
    const wt = worktreeDir(repo, agentId);
    const info = addWorktree(repo, wt, branch, attempt === 1 ? base : revParse(repo, branch));
    rt.tx(() => {
      rt.repos.tasks.update(card.id, { attempts: attempt, assigned_agent_id: agentId, updated_at: Date.now() });
      rt.repos.agents.update(agentId, { worktree_path: info.path, status: "working" });
      rt.emit({
        type: "git.worktree_created",
        agentId,
        taskId: card.id,
        payload: { path: info.path, branch, baseSha: base },
      });
    });
    // Lease gate (P10-02): the task's allowed globs must be free (or already ours). Conflicts block the
    // task with the holder's identity and send the holder a heads-up; nothing queues silently.
    const leases = new LeaseManager(rt.store);
    const grant = leases.acquire(card.id, agentId, writablePaths(card));
    if (grant.denied.length) {
      const holder = grant.denied[0]!;
      const holderRow = rt.repos.tasks.get(holder.holderTaskId);
      rt.tx(() => {
        leases.release(card.id); // keep it clean: partial grants do not linger while blocked
        if (holderRow?.assigned_agent_id)
          rt.emit({
            type: "agent.message",
            agentId: holderRow.assigned_agent_id,
            payload: {
              from: "scheduler",
              to: holderRow.assigned_agent_id,
              body: `${card.id} wants lease on ${holder.pattern} (yours until ${new Date(holder.expiresAt).toISOString()}). Release finished paths to unblock the sprint.`,
              kind: "lease_request",
              contextId: `task-${holderRow.id}`,
            },
          });
      });
      setStage(rt, card.id, "blocked", `lease held by ${holder.holderTaskId} (${holder.pattern})`);
      return { taskId: card.id, stage: "blocked", detail: `lease held by ${holder.holderTaskId}` };
    }
    setStage(rt, card.id, "working");
    // Workers run the developer *execution* profile (write/test/commit) for their lane; the role persona
    // (qa review, architect) is expressed through the task prompt and mode, not by swapping the tool profile.
    const worker = await host.ensureWorker(rt, agentId, { profile: "developer", displayName: agentId });
    // assignTask records the a2a_tasks row, turns INPUT/AUTH_REQUIRED into approvals and continues as a
    // referenced task once the human answers (§18.2).
    const { outcome } = await assignTask(rt, {
      url: worker.url,
      token: worker.token,
      contextId: `task-${card.id}`,
      ...(opts.signal ? { signal: opts.signal } : {}),
      message: {
        kind: "task_assign",
        from: "daemon",
        to: agentId,
        taskId: card.id,
        body: `${card.id}: ${card.title}${feedback ? `\n\nPrevious attempt feedback:\n${feedback}` : ""}`,
        data: {
          taskId: card.id,
          title: card.title,
          specYaml:
            taskCardYaml(card) +
            (feedback ? `\n# QA feedback from the previous attempt:\n# ${feedback.split("\n").join("\n# ")}\n` : ""),
          worktree: info.path,
          branch,
          allowedPaths: [...new Set([...writablePaths(card), ...TEST_GLOBS])],
          acceptance: card.acceptance,
          reqIds: card.req_ids,
          ...(mode ? { mode } : {}),
        },
      },
    });
    rt.tx(() => rt.repos.agents.update(agentId, { status: "idle" }));
    if (outcome.state !== "completed" && rt.shuttingDown) {
      // Daemon restart, not a task failure (live run: T-905 blocked "agent stopped:" and its lease then blocked
      // T-907). Requeue and free the paths; boot resumes the sprint and the task restarts on a fresh session.
      rt.tx(() => leases.release(card.id));
      setStage(rt, card.id, "working_queued", "daemon restart: requeued");
      return { taskId: card.id, stage: "working_queued", outcome, detail: "requeued (daemon restart)" };
    }
    if (outcome.state !== "completed") {
      setStage(rt, card.id, "blocked", `agent stopped: ${outcome.text.slice(0, 200)}`);
      return { taskId: card.id, stage: "blocked", outcome, detail: outcome.text };
    }
    if (mode === "integration" || isRebasing(info.path)) {
      // The agent edited the conflicted files; finish the rebase (it may stop again on a later commit).
      const c = continueIntegration(info.path);
      if (c.status === "conflicts" || c.status === "unresolved") {
        feedback = integrationFeedback(c);
        continue;
      }
      mode = undefined;
      rt.tx(() => rt.emit({ type: "git.rebased", agentId, taskId: card.id, payload: { branch, onto: INTEGRATED } }));
    } else if (revParse(repo, branch) === base) {
      feedback = "You did not commit anything. Commit your changes with git_commit.";
      leases.touch(card.id); // activity renews the lease (§16.5)
      continue;
    }
    // §16.3: rebase onto the latest integrated before asking to merge, if it moved while we worked. A conflict
    // is left to the merge queue, which reports it (git.conflict) and reopens the task with the files.
    if (revParse(repo, INTEGRATED) !== base) {
      const rb = rebaseOnto(info.path, INTEGRATED);
      if (rb.status === "rebased")
        rt.tx(() => rt.emit({ type: "git.rebased", agentId, taskId: card.id, payload: { branch, onto: rb.onto } }));
    }
    setStage(rt, card.id, "merging");
    setStage(rt, card.id, "qa_testing");
    const mergeArgs = {
      taskId: card.id,
      branch,
      agentId,
      ...(card.test_command ? { testCommand: card.test_command } : {}),
    };
    let merge = await requestMerge(rt, mergeArgs);
    if (merge.status === "conflict") {
      // Enter integration mode: rebase onto integrated in the worktree and leave any conflict for the agent.
      const s = startIntegration(info.path, INTEGRATED);
      if (s.status === "rebased") {
        // git resolved it on a replay (e.g. the conflicting change was already upstream): try once more now.
        rt.tx(() => rt.emit({ type: "git.rebased", agentId, taskId: card.id, payload: { branch, onto: INTEGRATED } }));
        merge = await requestMerge(rt, mergeArgs);
      } else if (s.status === "conflicts") {
        mode = "integration";
        feedback = integrationFeedback(s);
        setStage(rt, card.id, "working", "integration mode: resolve conflicts");
        continue;
      }
    }
    if (merge.status === "merged") {
      rt.tx(() => {
        rt.repos.tasks.update(card.id, { merge_sha: merge.integratedSha, updated_at: Date.now() });
        leases.release(card.id); // integrated now owns those paths
      });
      setStage(rt, card.id, "done");
      return { taskId: card.id, stage: "done", outcome, mergeSha: merge.integratedSha, detail: outcome.text };
    }
    feedback =
      merge.status === "conflict"
        ? `Your branch conflicts with integrated in: ${merge.files.join(", ")}. Rebase onto integrated and resolve.`
        : // P11-10: lead with the classified cause (a collection crash reports "0 failing" but is not a pass).
          `QA failed on the candidate (${merge.qa.failed} failing) — ${classifyLine(merge.qa.output)}\n${
            merge.qa.tests
              .filter((t) => t.status === "failed")
              .slice(0, 10)
              .map((t) => `${t.id}${t.message ? `: ${t.message}` : ""}`)
              .join("; ") || merge.qa.output.slice(-1500)
          }${qaRunHint(card.test_command ?? merge.qa.command ?? undefined, merge.qa.output, info.path)}`;
    setStage(rt, card.id, "working", "reopened by QA");
  }
  setStage(rt, card.id, "blocked", feedback);
  return { taskId: card.id, stage: "blocked", detail: feedback };
}

/** What the agent is told in integration mode: the conflict report and how to finish (TA §17.2). */
function integrationFeedback(s: Extract<IntegrationState, { status: "conflicts" | "unresolved" }>): string {
  return [
    `INTEGRATION MODE: your branch is being rebased onto integrated and stopped on conflicts in ${s.files.map((f) => f.path).join(", ")}.`,
    "Edit each file to keep BOTH sides' intent and remove every conflict marker, run the tests, then call",
    "integration_continue (do not git_commit; the rebase commits for you). Conflict report:",
    formatConflictReport(s.files),
  ].join("\n");
}

/**
 * How QA ran the gate, and the fix when the "missing module" is the project's own package. Live run: the developer's
 * own runs injected `sys.path.insert(0, '.')`, QA ran plain `pytest tests/test_seed.py` at the repo root, got
 * "No module named 'backend'" twice, and the task blocked labelled env_missing.
 */
export function qaRunHint(testCommand: string | undefined, output: string, worktree: string): string {
  const lines = [
    `\nQA runs exactly \`${testCommand ?? "the project's default test command"}\` from the repository root, with no extra`,
    "PYTHONPATH/NODE_PATH or sys.path changes: make that exact command pass.",
  ];
  const mod =
    /No module named ['"]([A-Za-z_][\w]*)/.exec(output)?.[1] ??
    /Cannot find module ['"]\.{0,2}\/?([\w-]+)/.exec(output)?.[1];
  if (mod && existsSync(join(worktree, mod)))
    lines.push(
      `\`${mod}\` is this project's own package, not a missing dependency: make it importable from the root (for`,
      "pytest an empty `conftest.py` at the repository root, plus `__init__.py` in the package), then rerun.",
    );
  return lines.join("\n");
}

const classifyLine = (output: string): string => {
  const c = classifyFailureByRules(output);
  return `${c.kind}: ${c.summary}`;
};
