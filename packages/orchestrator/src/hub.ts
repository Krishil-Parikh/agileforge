// ProjectHub: opens each project's control.sqlite, event log and outbox. The daemon is the single writer (TA §23).
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type AnyEvent, type EventInput, EventLog, type EventType, Outbox } from "@agileforge/events";
import { NotFoundError, newId, TraceWriter } from "@agileforge/shared";
import { openControlStore, type ProjectRow, Repos, type Store } from "@agileforge/store";
import { ensureProjectDirs, homeDir, type ProjectPaths, projectPaths, projectsDir } from "./paths.ts";

export class ProjectRuntime {
  readonly repos: Repos;
  readonly log: EventLog;
  readonly outbox: Outbox;
  /** Set by the daemon before it stops the workers: interrupted tasks are requeued, not blocked. */
  shuttingDown = false;
  /** Full call traces written by the daemon process (LLM calls, memory/dataset routes): <project>/logs/trace/. */
  readonly tracer: TraceWriter;

  constructor(
    readonly id: string,
    readonly store: Store,
    readonly paths: ProjectPaths,
    secrets: () => readonly string[] = () => [],
  ) {
    this.tracer = new TraceWriter(join(paths.logs, "trace"), "daemon", secrets);
    this.repos = new Repos(store);
    this.log = new EventLog(store, { secrets });
    this.outbox = new Outbox(store);
  }

  get project(): ProjectRow {
    return this.repos.projects.require(this.id);
  }

  /** Appends an event on the project's current timeline (in the caller's transaction, if any). */
  emit<T extends EventType>(input: EventInput<T>) {
    return this.log.append(this.id, this.project.timeline_id, input);
  }

  /** Runs `fn` in one transaction, so state changes, events and outbox rows commit together. */
  tx<T>(fn: () => T): T {
    return this.store.tx(fn);
  }

  close(): void {
    this.store.close();
  }
}

export interface NewProject {
  name: string;
  problemStatement: string;
  sourceType: ProjectRow["source_type"];
  sourceUri: string | null;
  workspaceMode: ProjectRow["workspace_mode"];
  repoPath?: string;
}

export class ProjectHub {
  private open = new Map<string, ProjectRuntime>();
  private listeners = new Set<(ev: AnyEvent) => void>();

  constructor(
    readonly home = homeDir(),
    private readonly secrets: () => readonly string[] = () => [],
  ) {}

  ids(): string[] {
    const dir = projectsDir(this.home);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((d) => existsSync(join(dir, d, "control.sqlite")));
  }

  get(id: string): ProjectRuntime {
    const hit = this.open.get(id);
    if (hit) return hit;
    const paths = projectPaths(id, this.home);
    if (!existsSync(paths.control)) throw new NotFoundError("project", id);
    return this.attach(id, paths);
  }

  has(id: string): boolean {
    return this.open.has(id) || existsSync(projectPaths(id, this.home).control);
  }

  all(): ProjectRuntime[] {
    return this.ids().map((id) => this.get(id));
  }

  create(input: NewProject): ProjectRuntime {
    const id = newId("prj");
    const paths = projectPaths(id, this.home);
    ensureProjectDirs(paths);
    const rt = this.attach(id, paths);
    const now = Date.now();
    rt.tx(() => {
      rt.repos.projects.insert({
        id,
        name: input.name,
        problem_statement: input.problemStatement,
        source_type: input.sourceType,
        source_uri: input.sourceUri,
        repo_path: input.repoPath ?? paths.repo,
        workspace_mode: input.workspaceMode,
        phase: "initializing",
        paused: 0,
        complexity_score: null,
        degraded_modes_json: "[]",
        active_checkpoint_id: null,
        timeline_id: newId("tl"),
        created_at: now,
        updated_at: now,
      });
      rt.emit({ type: "project.created", payload: { name: input.name, sourceType: input.sourceType } });
    });
    return rt;
  }

  /** Hub-wide event fan-out (all projects), used by the daemon for cross-project views. */
  onEvent(fn: (ev: AnyEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private attach(id: string, paths: ProjectPaths): ProjectRuntime {
    const rt = new ProjectRuntime(id, openControlStore(paths.control), paths, this.secrets);
    rt.log.subscribe((ev) => {
      for (const l of this.listeners) l(ev);
    });
    this.open.set(id, rt);
    return rt;
  }

  /** Closes and forgets one project's handles (before swapping its DB file on a checkpoint restore). */
  detach(id: string): void {
    const rt = this.open.get(id);
    if (!rt) return;
    rt.close();
    this.open.delete(id);
  }

  closeAll(): void {
    for (const rt of this.open.values()) rt.close();
    this.open.clear();
  }
}
