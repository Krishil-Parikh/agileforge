// Wire DTOs of the daemon HTTP API (TA §26). The TUI and CLI depend only on these and the event types.

export type ProjectStateBadge = "RUNNING" | "PAUSED" | "RECOVERY" | "SME REVIEW" | "KICKOFF" | "DONE" | "SETUP";

export interface ProjectSummary {
  id: string;
  name: string;
  phase: string;
  paused: boolean;
  badge: ProjectStateBadge;
  lastActivity: number;
  spentUsd: number;
  budgetUsd: number;
  needsRecovery: boolean;
  recoverySummary?: string;
  pendingApprovals: number;
}

export interface AgentView {
  id: string;
  role: string;
  displayName: string;
  lane: string | null;
  mode: string;
  status: string;
  modelProfile: string;
  skills: string[];
  taskId: string | null;
  worktreePath: string | null;
  doing: string | null;
  contextPct: number;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  costUsd: number;
}

export interface TaskView {
  id: string;
  title: string;
  lane: string | null;
  stage: string;
  sprintId: string | null;
  assignedAgentId: string | null;
  branch: string | null;
  mergeSha: string | null;
  attempts: number;
  dependsOn: string[];
  spec: Record<string, unknown>;
}

export interface ApprovalView {
  id: string;
  kind: string;
  title: string;
  agentId: string | null;
  status: string;
  payload: Record<string, unknown>;
  response: Record<string, unknown> | null;
  createdAt: number;
  resolvedAt: number | null;
  blocking: boolean;
}

export interface CheckpointView {
  id: string;
  timelineId: string;
  parentId: string | null;
  kind: string;
  label: string;
  eventSeq: number;
  integratedSha: string;
  createdAt: number;
}

export interface ProjectState {
  project: ProjectSummary & {
    problemStatement: string;
    repoPath: string;
    sourceType: string;
    timelineId: string;
    degradedModes: string[];
    complexityScore: number | null;
    integratedSha: string | null;
    sprint: { id: string; number: number; goal: string; status: string } | null;
  };
  agents: AgentView[];
  tasks: TaskView[];
  approvals: ApprovalView[];
  checkpoints: CheckpointView[];
  /** Latest version of each contract (P10-14: contract edges in the DAG, agent inspector). */
  contracts?: ContractView[];
  /** Active (unreleased, unexpired) path leases (P10-14: agent inspector). */
  leases?: LeaseView[];
  lastSeq: number;
}

export interface ContractView {
  id: string;
  name: string;
  kind: string;
  version: number;
  status: string;
  ownerAgentId: string;
  consumerAgentIds: string[];
}

export interface LeaseView {
  taskId: string;
  agentId: string;
  pattern: string;
  mode: string;
  expiresAt: number;
}

export type CheckStatus = "ok" | "missing" | "optional" | "outdated" | "degraded";

export interface EnvCheck {
  id: string;
  label: string;
  needed: string;
  found: string | null;
  version: string | null;
  status: CheckStatus;
  neededBy: string[];
  installable: boolean;
  detail?: string;
}

export interface EnvReport {
  os: string;
  arch: string;
  shell: string;
  cpus: number;
  ramGb: number;
  diskFreeGb: number | null;
  checks: EnvCheck[];
  llm: {
    providers: Array<{ id: string; available: boolean; models: string[] }>;
    keysPresent: string[];
    embedder: { tier: string; model: string | null; reason?: string };
    profiles: Record<string, string>;
  };
  degradedModes: string[];
  scannedAt: number;
}

export interface CreateProjectInput {
  name: string;
  problemStatement: string;
  source: { type: "greenfield" } | { type: "github_url"; url: string } | { type: "local_dir"; path: string };
  workspaceMode?: "isolated" | "in_place";
  documents?: string[];
  datasets?: string[];
  constraints?: string;
  budgetUsd?: number;
  maxDevelopers?: number;
}

export interface ApiEnvelope<T> {
  data: T;
}
