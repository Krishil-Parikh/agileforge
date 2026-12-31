/** Response shapes of the daemon API used by the project pages and the workbench. */
export interface ProjectSummary {
  id: string; name: string; phase: string; paused: boolean; badge: string; lastActivity: number; spentUsd: number; budgetUsd: number;
  needsRecovery: boolean; recoverySummary?: string; pendingApprovals: number;
}

export interface AgentView {
  id: string; role: string; displayName: string; lane: string | null; mode: string; status: string; modelProfile: string; skills: string[]; taskId: string | null;
  worktreePath: string | null; doing: string | null; tokensIn: number; tokensCached: number; tokensOut: number; costUsd: number;
}

export interface AgentDetail extends AgentView {
  recentTools: { tool: string; state: string; started_at: number }[];
  leases: { pattern: string; mode: string; task_id: string }[];
}

export interface TaskSpec { req_ids?: string[]; acceptance?: string[]; allowed_paths?: string[]; contracts?: string[]; estimate?: string; description?: string }

export interface TaskView {
  id: string; title: string; lane: string | null; stage: string; sprintId: string | null; assignedAgentId: string | null; branch: string | null; mergeSha: string | null;
  attempts: number; dependsOn: string[]; spec: TaskSpec;
}

export interface ApprovalView {
  id: string; kind: string; title: string; agentId: string | null; status: string; payload: Record<string, unknown>; response: Record<string, unknown> | null;
  createdAt: number; resolvedAt: number | null; blocking: boolean;
}

export interface ProjectState {
  project: ProjectSummary & {
    problemStatement: string; repoPath: string; sourceType: string; degradedModes: string[]; integratedSha: string | null;
    sprint: { id: string; number: number; goal: string; status: string } | null;
  };
  agents: AgentView[];
  tasks: TaskView[];
  approvals: ApprovalView[];
  contracts?: { id: string; name: string; kind: string; version: number; status: string; ownerAgentId: string; consumerAgentIds: string[] }[];
  leases?: { taskId: string; agentId: string; pattern: string; mode: string; expiresAt: number }[];
  lastSeq: number;
}

export interface Overview {
  started: boolean;
  wizard: { source?: { type: string; url?: string; path?: string }; documents?: string[]; datasets?: string[]; constraints?: string } | null;
  agreements: string | null;
  sprintPlan: { taskIds: string[]; points: number; capacity: number } | null;
  sprints: { id: string; number: number; goal: string; status: string; startedAt: number | null; completedAt: number | null; tasks: number; done: number }[];
  /** Every task the team thought of; `scheduled` ones are on the board already. */
  backlog?: BacklogItem[];
}

export interface BacklogItem { id: string; title: string; lane: string; reqIds: string[]; dependsOn: string[]; estimate: string; scheduled: boolean }

export interface DaemonEvent { seq: number; ts: number; type: string; payload: Record<string, unknown>; agentId: string | null; taskId: string | null }

export interface DocumentView {
  kind: string; content: string; version: number; approved: boolean; sections: string[]; openRequests: number;
  comments: { id: string; section: string; text: string; author: string; ts: number; resolved: boolean }[];
  consistency: unknown[]; mermaid: { standard: string; problems: unknown[] };
}

export interface DiffEntry { state: string; sha: string; path: string; added: number; removed: number; agentId: string | null; taskId: string | null; subject: string; ts: number }

export interface GitView {
  integratedSha: string | null; worktrees: { agent: string; branch: string; path: string; ahead: number; behind: number }[]; behindCount: number;
  queue: { current: unknown; queue: unknown[] }; conflicts: { taskId: string; files: string[] }[]; shadowRefs: number;
}

export interface CostRow { key: string; calls: number; inputTokens: number; cachedInputTokens: number; outputTokens: number; costUsd: number }
export interface Costs {
  by: string; rows: CostRow[]; total: CostRow; series: number[]; fallbacks: { from: string; to: string; count: number; lastReason: string }[];
  budgets: { project_usd: number; per_sprint_usd: number; advisor_calls_per_sprint: number; spentProjectUsd: number; spentSprintUsd: number };
}

export interface Oversight {
  calls: {
    id: string; agentId: string; taskId: string | null; topic: string; model: string; costUsd: number; outcome: string | null; at: number;
    advice: { diagnosis?: string; recommendedSteps?: string[]; risks?: string[]; validation?: string[] };
  }[];
  usage: { calls: number; usd: number }; budget: { calls: number; usd: number };
  alerts: { agentId: string | null; taskId: string | null; detector: string; severity: string; message: string; action?: string; at: number }[];
}

export interface Verification {
  integratedSha: string | null; verification: { sha: string; allMet: boolean; gaps: unknown[]; at: number } | null; report: string | null;
  rtm: { req: string; tasks: string[]; commits: { sha: string; task: string; subject: string }[]; testFiles: string[]; results: unknown[]; status: string }[];
  reviewFlags?: { taskId: string; files: string[] }[];
}

export interface Checkpoint { id: string; timeline_id: string; parent_id: string | null; kind: string; label: string; event_seq: number; integrated_sha: string; created_at: number }

export interface Seat { id: string; role: string; displayName: string; modelProfile: string; lane: string | null; skills: string[] }
export interface Team {
  complexity: { score: number; parts: Record<string, { value: string; points: number }> } | null;
  roster: { developers: number; maxParallel: number; couplingNote: string | null; seats: Seat[] };
  approved: boolean;
}

export interface TraceRow {
  id: string; ts: number; kind: string; name: string; agentId?: string; taskId?: string; durationMs: number; ok: boolean; preview?: string; input?: unknown; output?: unknown;
}

export interface EnvReport {
  os: string; arch: string; shell: string; cpus: number; ramGb: number; diskFreeGb: number | null;
  checks: { id: string; label: string; needed: string; version: string | null; status: string; neededBy: string[]; detail?: string }[];
  llm: { providers: { id: string; available: boolean; models: string[] }[]; keysPresent: string[]; embedder: { tier: string; model: string | null; reason?: string }; profiles: Record<string, string> };
  degradedModes: string[];
}

export interface OpenRouterKeyCheck { key: number; state: 'works' | 'rate_limited' | 'no_credits' | 'rejected' | 'no_answer'; detail?: string }
export interface SetupStatus { gemini: { present: boolean; source: string | null }; openrouter: { keys: number; model: string }; ollama: string[] | null; ollamaNoTools: string[]; chain: string[]; home: string }

export interface Ingest {
  phase: string;
  report: {
    graph?: { nodes: number; edges: number; files: number }; datasets?: { name: string; rows: number; columns: number }[]; documents?: { note: string; kind: string }[];
    memory?: { notes: number; chunks: number; embedded: number; embedModel: string | null }; degraded?: string[]; errors?: unknown[];
  } | null;
}
