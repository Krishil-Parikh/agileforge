-- 0001_core: control.sqlite core schema, verbatim from docs/technical_approach.md §23.
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  problem_statement TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('github_url','local_dir','greenfield')),
  source_uri TEXT,
  repo_path TEXT NOT NULL,
  workspace_mode TEXT NOT NULL DEFAULT 'isolated' CHECK (workspace_mode IN ('isolated','in_place')),
  phase TEXT NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  complexity_score REAL,
  degraded_modes_json TEXT NOT NULL DEFAULT '[]',
  active_checkpoint_id TEXT,
  timeline_id TEXT NOT NULL,            -- changes when you fork from a checkpoint
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('scrum_master','architect','developer','qa','verifier')),
  display_name TEXT NOT NULL,
  lane TEXT,                             -- frontend | backend | data | infra | null
  skills_json TEXT NOT NULL DEFAULT '[]',
  model_profile TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'development',
  status TEXT NOT NULL CHECK (status IN ('idle','working','waiting_input','paused','stopped','error')),
  a2a_endpoint TEXT,
  worktree_path TEXT,
  session_file TEXT NOT NULL,
  session_leaf_id TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_cached INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0
);

CREATE TABLE sprints (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  goal TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planned','active','review','retro','completed')),
  base_integrated_sha TEXT NOT NULL,
  final_integrated_sha TEXT,
  started_at INTEGER,
  completed_at INTEGER,
  UNIQUE (project_id, number)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sprint_id TEXT REFERENCES sprints(id),
  title TEXT NOT NULL,
  spec_yaml TEXT NOT NULL,               -- full task card (§16.1)
  lane TEXT,
  stage TEXT NOT NULL,                   -- §16.6
  assigned_agent_id TEXT REFERENCES agents(id),
  branch TEXT,
  merge_sha TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE task_deps (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on)
);

CREATE TABLE contracts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('api_contract','db_schema','type_def','event_schema','file_scope')),
  version INTEGER NOT NULL DEFAULT 1,
  owner_agent_id TEXT NOT NULL REFERENCES agents(id),
  consumer_agent_ids_json TEXT NOT NULL DEFAULT '[]',
  spec TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('proposed','agreed','fulfilled','verified','broken')),
  verified_sha TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE leases (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('exclusive_write','shared_read')),
  acquired_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  released_at INTEGER
);

CREATE TABLE meetings (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('kickoff','sprint_planning','standup','contract_sync','review','retro','grooming')),
  sprint_id TEXT REFERENCES sprints(id),
  a2a_context_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','decided','deadlocked','closed')),
  summary_doc_path TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('prd','technical_approach','design','sprint_plan','standup','review','retro','verification')),
  version INTEGER NOT NULL,
  path TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','in_review','changes_requested','approved','superseded')),
  content_sha256 TEXT NOT NULL,
  approved_at INTEGER,
  UNIQUE (project_id, kind, version)
);

CREATE TABLE a2a_tasks (
  task_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  context_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  receiver TEXT NOT NULL,
  state TEXT NOT NULL,
  messages_json TEXT NOT NULL DEFAULT '[]',
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  reference_task_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE tool_executions (
  call_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  task_id TEXT REFERENCES tasks(id),
  tool TEXT NOT NULL,
  args_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('NOT_STARTED','IN_FLIGHT','COMPLETED','OUTCOME_UNKNOWN','DENIED')),
  result_summary TEXT,
  diff TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT REFERENCES agents(id),
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  payload_json TEXT NOT NULL,            -- command, diff, options, impact, reversible
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','skipped','answered')),
  response_json TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE TABLE advisor_calls (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requester_agent_id TEXT NOT NULL REFERENCES agents(id),
  task_id TEXT REFERENCES tasks(id),
  topic TEXT NOT NULL,
  evidence_ref TEXT NOT NULL,
  advice_json TEXT,
  model TEXT NOT NULL,
  cost_usd REAL NOT NULL DEFAULT 0,
  outcome TEXT CHECK (outcome IN ('resolved','partially','not_resolved')),
  created_at INTEGER NOT NULL
);

CREATE TABLE checkpoints (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  timeline_id TEXT NOT NULL,
  parent_id TEXT REFERENCES checkpoints(id),
  kind TEXT NOT NULL,                    -- project_start | post_ingestion | post_kickoff_debate | sme_docs_approved | sprint_start | standup_complete | task_merged | sprint_review | sprint_retro_complete | pre_verification | completed | manual
  label TEXT NOT NULL,                   -- "Sprint 1 · Standup 1"
  event_seq INTEGER NOT NULL,            -- last event included
  integrated_sha TEXT NOT NULL,
  shadow_ref TEXT NOT NULL,              -- refs/agileforge/checkpoints/<id>
  memory_tree_oid TEXT NOT NULL,
  db_snapshot_path TEXT NOT NULL,
  agent_cursors_json TEXT NOT NULL,      -- { agentId: { sessionFile, leafId } }
  created_at INTEGER NOT NULL
);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  agent_id TEXT,
  task_id TEXT,
  payload_json TEXT NOT NULL
);
CREATE INDEX events_project_seq ON events (project_id, seq);

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                    -- a2a_send | git_merge | graph_refresh | notify
  dedupe_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','in_flight','done','dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  last_error TEXT
);
