// Row shapes for control.sqlite (TA §23). JSON columns stay strings at this layer.

export type ProjectPhase =
  | "initializing"
  | "preflight"
  | "ingesting"
  | "team_forming"
  | "kickoff"
  | "docs_draft"
  | "sme_review"
  | "sprint_planning"
  | "sprint_active"
  | "sprint_review"
  | "retro"
  | "verifying"
  | "completed";

export interface ProjectRow {
  id: string;
  name: string;
  problem_statement: string;
  source_type: "github_url" | "local_dir" | "greenfield";
  source_uri: string | null;
  repo_path: string;
  workspace_mode: "isolated" | "in_place";
  phase: ProjectPhase;
  paused: number;
  complexity_score: number | null;
  degraded_modes_json: string;
  active_checkpoint_id: string | null;
  timeline_id: string;
  created_at: number;
  updated_at: number;
}

export type AgentRole = "scrum_master" | "architect" | "developer" | "qa" | "verifier";
export type AgentStatus = "idle" | "working" | "waiting_input" | "paused" | "stopped" | "error";

export interface AgentRow {
  id: string;
  project_id: string;
  role: AgentRole;
  display_name: string;
  lane: string | null;
  skills_json: string;
  model_profile: string;
  mode: string;
  status: AgentStatus;
  a2a_endpoint: string | null;
  worktree_path: string | null;
  session_file: string;
  session_leaf_id: string | null;
  tokens_in: number;
  tokens_cached: number;
  tokens_out: number;
  cost_usd: number;
}

export interface SprintRow {
  id: string;
  project_id: string;
  number: number;
  goal: string;
  status: "planned" | "active" | "review" | "retro" | "completed";
  base_integrated_sha: string;
  final_integrated_sha: string | null;
  started_at: number | null;
  completed_at: number | null;
}

export type TaskStage =
  | "needs_human_answer"
  | "needs_human_review"
  | "blocked"
  | "working"
  | "working_queued"
  | "merging"
  | "qa_testing"
  | "done"
  | "canceled";

export interface TaskRow {
  id: string;
  project_id: string;
  sprint_id: string | null;
  title: string;
  spec_yaml: string;
  lane: string | null;
  stage: TaskStage;
  assigned_agent_id: string | null;
  branch: string | null;
  merge_sha: string | null;
  attempts: number;
  created_at: number;
  updated_at: number;
}

export interface TaskDepRow {
  task_id: string;
  depends_on: string;
}

export type ContractKind = "api_contract" | "db_schema" | "type_def" | "event_schema" | "file_scope";
export type ContractStatus = "proposed" | "agreed" | "fulfilled" | "verified" | "broken";
export interface ContractRow {
  id: string;
  project_id: string;
  name: string;
  kind: ContractKind;
  version: number;
  owner_agent_id: string;
  consumer_agent_ids_json: string;
  spec: string;
  status: ContractStatus;
  verified_sha: string | null;
  updated_at: number;
}

export interface LeaseRow {
  id: string;
  task_id: string;
  agent_id: string;
  pattern: string;
  mode: "exclusive_write" | "shared_read";
  acquired_at: number;
  expires_at: number;
  released_at: number | null;
}

export type MeetingKind =
  | "kickoff"
  | "sprint_planning"
  | "standup"
  | "contract_sync"
  | "review"
  | "retro"
  | "grooming";
export interface MeetingRow {
  id: string;
  project_id: string;
  kind: MeetingKind;
  sprint_id: string | null;
  a2a_context_id: string;
  status: "running" | "decided" | "deadlocked" | "closed";
  summary_doc_path: string | null;
  started_at: number;
  ended_at: number | null;
}

export type DocumentKind =
  | "prd"
  | "technical_approach"
  | "design"
  | "sprint_plan"
  | "standup"
  | "review"
  | "retro"
  | "verification";
export interface DocumentRow {
  id: string;
  project_id: string;
  kind: DocumentKind;
  version: number;
  path: string;
  status: "draft" | "in_review" | "changes_requested" | "approved" | "superseded";
  content_sha256: string;
  approved_at: number | null;
}

export interface A2ATaskRow {
  task_id: string;
  project_id: string;
  context_id: string;
  sender: string;
  receiver: string;
  state: string;
  messages_json: string;
  artifacts_json: string;
  reference_task_ids_json: string;
  created_at: number;
  updated_at: number;
}

export type ToolExecState = "NOT_STARTED" | "IN_FLIGHT" | "COMPLETED" | "OUTCOME_UNKNOWN" | "DENIED";
export interface ToolExecutionRow {
  call_id: string;
  project_id: string;
  agent_id: string;
  task_id: string | null;
  tool: string;
  args_json: string;
  state: ToolExecState;
  result_summary: string | null;
  diff: string | null;
  started_at: number;
  finished_at: number | null;
}

export type ApprovalStatus = "pending" | "approved" | "rejected" | "skipped" | "answered";
export interface ApprovalRow {
  id: string;
  project_id: string;
  agent_id: string | null;
  kind: string;
  title: string;
  payload_json: string;
  status: ApprovalStatus;
  response_json: string | null;
  created_at: number;
  resolved_at: number | null;
}

export interface AdvisorCallRow {
  id: string;
  project_id: string;
  requester_agent_id: string;
  task_id: string | null;
  topic: string;
  evidence_ref: string;
  advice_json: string | null;
  model: string;
  cost_usd: number;
  outcome: "resolved" | "partially" | "not_resolved" | null;
  created_at: number;
}

export interface CheckpointRow {
  id: string;
  project_id: string;
  timeline_id: string;
  parent_id: string | null;
  kind: string;
  label: string;
  event_seq: number;
  integrated_sha: string;
  shadow_ref: string;
  memory_tree_oid: string;
  db_snapshot_path: string;
  agent_cursors_json: string;
  created_at: number;
}

export interface EventRow {
  seq: number;
  project_id: string;
  timeline_id: string;
  ts: number;
  type: string;
  agent_id: string | null;
  task_id: string | null;
  payload_json: string;
}

export interface OutboxRow {
  id: string;
  kind: string;
  dedupe_key: string;
  payload_json: string;
  status: "queued" | "in_flight" | "done" | "dead";
  attempts: number;
  next_at: number;
  last_error: string | null;
}
