// Builds the wire DTOs (events/api.ts) the TUI renders from control.sqlite rows.
import type {
  AgentView,
  ApprovalView,
  CheckpointView,
  ProjectState,
  ProjectStateBadge,
  ProjectSummary,
  TaskView,
} from "@agileforge/events";
import { type AgentRow, type ApprovalRow, type ProjectRow, parseJson, type TaskRow } from "@agileforge/store";
import { parse as parseYaml } from "yaml";
import type { ProjectRuntime } from "./hub.ts";

const BLOCKING_APPROVALS = new Set([
  "env_install",
  "env_skip_degrade",
  "sme_doc_review",
  "sprint_plan",
  "debate_deadlock",
  "budget_limit",
  "merge_to_main",
]);

export function badgeFor(p: ProjectRow, needsRecovery: boolean): ProjectStateBadge {
  if (needsRecovery) return "RECOVERY";
  if (p.paused) return "PAUSED";
  if (p.phase === "completed") return "DONE";
  if (p.phase === "sme_review") return "SME REVIEW";
  if (p.phase === "kickoff" || p.phase === "docs_draft") return "KICKOFF";
  if (["initializing", "preflight", "ingesting", "team_forming"].includes(p.phase)) return "SETUP";
  return "RUNNING";
}

export interface RecoveryInfo {
  needed: boolean;
  summary?: string;
}

export function summary(
  rt: ProjectRuntime,
  recovery: RecoveryInfo = { needed: false },
  budgetUsd = 40,
): ProjectSummary {
  const p = rt.project;
  const spent =
    rt.store.get<{ s: number | null }>("SELECT SUM(cost_usd) AS s FROM agents WHERE project_id=$p", { p: p.id })?.s ??
    0;
  const last = rt.store.get<{ ts: number | null }>("SELECT MAX(ts) AS ts FROM events WHERE project_id=$p", {
    p: p.id,
  })?.ts;
  return {
    id: p.id,
    name: p.name,
    phase: p.phase,
    paused: !!p.paused,
    badge: badgeFor(p, recovery.needed),
    lastActivity: last ?? p.updated_at,
    spentUsd: Math.round(spent * 100) / 100,
    budgetUsd,
    needsRecovery: recovery.needed,
    ...(recovery.summary ? { recoverySummary: recovery.summary } : {}),
    pendingApprovals: rt.repos.pendingApprovals(p.id).length,
  };
}

export function agentView(a: AgentRow, doing: string | null = null, taskId: string | null = null): AgentView {
  return {
    id: a.id,
    role: a.role,
    displayName: a.display_name,
    lane: a.lane,
    mode: a.mode,
    status: a.status,
    modelProfile: a.model_profile,
    skills: parseJson<string[]>(a.skills_json, []),
    taskId,
    worktreePath: a.worktree_path,
    doing,
    contextPct: 0,
    tokensIn: a.tokens_in,
    tokensCached: a.tokens_cached,
    tokensOut: a.tokens_out,
    costUsd: a.cost_usd,
  };
}

export function taskView(t: TaskRow, deps: string[]): TaskView {
  let spec: Record<string, unknown> = {};
  try {
    spec = (parseYaml(t.spec_yaml) as Record<string, unknown>) ?? {};
  } catch {}
  return {
    id: t.id,
    title: t.title,
    lane: t.lane,
    stage: t.stage,
    sprintId: t.sprint_id,
    assignedAgentId: t.assigned_agent_id,
    branch: t.branch,
    mergeSha: t.merge_sha,
    attempts: t.attempts,
    dependsOn: deps,
    spec,
  };
}

export function approvalView(a: ApprovalRow): ApprovalView {
  return {
    id: a.id,
    kind: a.kind,
    title: a.title,
    agentId: a.agent_id,
    status: a.status,
    payload: parseJson(a.payload_json, {}),
    response: parseJson(a.response_json, null),
    createdAt: a.created_at,
    resolvedAt: a.resolved_at,
    blocking: BLOCKING_APPROVALS.has(a.kind),
  };
}

export function projectState(rt: ProjectRuntime, recovery?: RecoveryInfo, budgetUsd?: number): ProjectState {
  const p = rt.project;
  const deps = rt.repos.allDeps(p.id);
  const sprint = rt.store.get<{ id: string; number: number; goal: string; status: string }>(
    "SELECT id, number, goal, status FROM sprints WHERE project_id=$p ORDER BY number DESC LIMIT 1",
    { p: p.id },
  );
  const working = new Map(
    rt.repos.tasks
      .where({ project_id: p.id })
      .filter((t) => t.assigned_agent_id && ["working", "merging", "qa_testing"].includes(t.stage))
      .map((t) => [t.assigned_agent_id!, t]),
  );
  const integrated = rt.store.get<{ s: string | null }>(
    "SELECT integrated_sha AS s FROM checkpoints WHERE project_id=$p AND timeline_id=$t ORDER BY created_at DESC LIMIT 1",
    { p: p.id, t: p.timeline_id },
  )?.s;
  const checkpoints: CheckpointView[] = rt.repos.checkpointsFor(p.id).map((c) => ({
    id: c.id,
    timelineId: c.timeline_id,
    parentId: c.parent_id,
    kind: c.kind,
    label: c.label,
    eventSeq: c.event_seq,
    integratedSha: c.integrated_sha,
    createdAt: c.created_at,
  }));
  return {
    project: {
      ...summary(rt, recovery, budgetUsd),
      problemStatement: p.problem_statement,
      repoPath: p.repo_path,
      sourceType: p.source_type,
      timelineId: p.timeline_id,
      degradedModes: parseJson<string[]>(p.degraded_modes_json, []),
      complexityScore: p.complexity_score,
      integratedSha: integrated ?? null,
      sprint: sprint ?? null,
    },
    agents: rt.repos.agents.where({ project_id: p.id }).map((a) => {
      const t = working.get(a.id);
      return agentView(a, t ? `${t.stage} ${t.id}` : null, t?.id ?? null);
    }),
    tasks: rt.repos.tasks.where({ project_id: p.id }, "id").map((t) =>
      taskView(
        t,
        deps.filter((d) => d.task_id === t.id).map((d) => d.depends_on),
      ),
    ),
    contracts: rt.store
      .all<{
        id: string;
        name: string;
        kind: string;
        version: number;
        status: string;
        owner_agent_id: string;
        consumer_agent_ids_json: string;
      }>(
        `SELECT c.* FROM contracts c WHERE c.project_id=$p AND c.version =
           (SELECT MAX(version) FROM contracts x WHERE x.project_id=c.project_id AND x.name=c.name) ORDER BY c.name`,
        { p: p.id },
      )
      .map((c) => ({
        id: c.id,
        name: c.name,
        kind: c.kind,
        version: c.version,
        status: c.status,
        ownerAgentId: c.owner_agent_id,
        consumerAgentIds: parseJson<string[]>(c.consumer_agent_ids_json, []),
      })),
    leases: rt.store
      .all<{ task_id: string; agent_id: string; pattern: string; mode: string; expires_at: number }>(
        `SELECT l.task_id, l.agent_id, l.pattern, l.mode, l.expires_at FROM leases l JOIN tasks t ON t.id=l.task_id
         WHERE t.project_id=$p AND l.released_at IS NULL AND l.expires_at > $now ORDER BY l.agent_id, l.pattern`,
        { p: p.id, now: Date.now() },
      )
      .map((l) => ({
        taskId: l.task_id,
        agentId: l.agent_id,
        pattern: l.pattern,
        mode: l.mode,
        expiresAt: l.expires_at,
      })),
    approvals: rt.store
      .all<ApprovalRow>(
        "SELECT * FROM approvals WHERE project_id=$p ORDER BY status='pending' DESC, created_at DESC LIMIT 200",
        {
          p: p.id,
        },
      )
      .map(approvalView),
    checkpoints,
    lastSeq: rt.log.lastSeq(p.id),
  };
}
