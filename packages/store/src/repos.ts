import type { Store } from "./db.ts";
import { Table } from "./table.ts";
import type {
  A2ATaskRow,
  AdvisorCallRow,
  AgentRow,
  ApprovalRow,
  CheckpointRow,
  ContractRow,
  DocumentRow,
  LeaseRow,
  MeetingRow,
  ProjectRow,
  SprintRow,
  TaskDepRow,
  TaskRow,
  ToolExecutionRow,
} from "./types.ts";

/** All typed repositories for one control.sqlite. Events and outbox live in @agileforge/events. */
export class Repos {
  readonly projects: Table<ProjectRow, "id">;
  readonly agents: Table<AgentRow, "id">;
  readonly sprints: Table<SprintRow, "id">;
  readonly tasks: Table<TaskRow, "id">;
  readonly contracts: Table<ContractRow, "id">;
  readonly leases: Table<LeaseRow, "id">;
  readonly meetings: Table<MeetingRow, "id">;
  readonly documents: Table<DocumentRow, "id">;
  readonly a2aTasks: Table<A2ATaskRow, "task_id">;
  readonly toolExecutions: Table<ToolExecutionRow, "call_id">;
  readonly approvals: Table<ApprovalRow, "id">;
  readonly advisorCalls: Table<AdvisorCallRow, "id">;
  readonly checkpoints: Table<CheckpointRow, "id">;

  constructor(readonly store: Store) {
    this.projects = new Table(store, "projects", "id");
    this.agents = new Table(store, "agents", "id");
    this.sprints = new Table(store, "sprints", "id");
    this.tasks = new Table(store, "tasks", "id");
    this.contracts = new Table(store, "contracts", "id");
    this.leases = new Table(store, "leases", "id");
    this.meetings = new Table(store, "meetings", "id");
    this.documents = new Table(store, "documents", "id");
    this.a2aTasks = new Table(store, "a2a_tasks", "task_id");
    this.toolExecutions = new Table(store, "tool_executions", "call_id");
    this.approvals = new Table(store, "approvals", "id");
    this.advisorCalls = new Table(store, "advisor_calls", "id");
    this.checkpoints = new Table(store, "checkpoints", "id");
  }

  // ---- task dependencies (composite key, so not a Table) ----
  addDep(taskId: string, dependsOn: string): void {
    this.store.run("INSERT OR IGNORE INTO task_deps (task_id, depends_on) VALUES ($t, $d)", {
      t: taskId,
      d: dependsOn,
    });
  }
  depsOf(taskId: string): string[] {
    return this.store
      .all<TaskDepRow>("SELECT * FROM task_deps WHERE task_id = $t", { t: taskId })
      .map((r) => r.depends_on);
  }
  allDeps(projectId: string): TaskDepRow[] {
    return this.store.all<TaskDepRow>(
      "SELECT d.* FROM task_deps d JOIN tasks t ON t.id = d.task_id WHERE t.project_id = $p",
      { p: projectId },
    );
  }

  // ---- common queries ----
  pendingApprovals(projectId: string): ApprovalRow[] {
    return this.store.all<ApprovalRow>(
      "SELECT * FROM approvals WHERE project_id = $p AND status = 'pending' ORDER BY created_at",
      { p: projectId },
    );
  }
  activeLeases(now: number): LeaseRow[] {
    return this.store.all<LeaseRow>("SELECT * FROM leases WHERE released_at IS NULL AND expires_at > $n", {
      n: now,
    });
  }
  inFlightTools(): ToolExecutionRow[] {
    return this.store.all<ToolExecutionRow>("SELECT * FROM tool_executions WHERE state = 'IN_FLIGHT'");
  }
  latestDocument(projectId: string, kind: DocumentRow["kind"]): DocumentRow | undefined {
    return this.store.get<DocumentRow>(
      "SELECT * FROM documents WHERE project_id = $p AND kind = $k ORDER BY version DESC LIMIT 1",
      { p: projectId, k: kind },
    );
  }
  checkpointsFor(projectId: string): CheckpointRow[] {
    return this.store.all<CheckpointRow>(
      "SELECT * FROM checkpoints WHERE project_id = $p ORDER BY created_at, id",
      { p: projectId },
    );
  }
}

/** Parses a `*_json` column with a fallback. */
export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
