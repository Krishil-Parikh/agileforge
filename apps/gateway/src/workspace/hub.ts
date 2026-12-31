// One live workspace per open project: follows the daemon's event stream, rebuilds the snapshot when something changed
// and tells every connected browser what is different. Owner: apps/gateway.
import type { ApprovalView, DaemonClient, ProjectState } from "@agileforge/events";
import { ArtifactReader } from "./artifacts.ts";
import { type Change, diffSnapshots, everything } from "./diff.ts";
import { ProjectFeed } from "./feed.ts";
import { buildSnapshot } from "./snapshot.ts";
import type { Overview, Sources } from "./sources.ts";
import { clock, SME_ID, type WireEvent, type WireMessage, type WireSnapshot } from "./wire.ts";

const REBUILD_MS = 200;
const DOC_PHASES = new Set(["docs_draft", "sme_review"]);

export class WorkspaceHub {
  feed = new ProjectFeed();
  /** Autopilot answers the routine gates for the SME (see autopilot.ts); off until the SME turns it on. */
  autopilot = false;
  lastUsed = Date.now();
  sources: Sources | null = null;
  private snapshot: WireSnapshot | null = null;
  private version = 0;
  private stateDirty = true;
  private docsDirty = true;
  private readonly notes: { ts: number; message: WireMessage }[] = [];
  private readonly listeners = new Set<(ev: WireEvent) => void>();
  private readonly watchers = new Set<() => void>();
  private abort = new AbortController();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private building: Promise<void> | null = null;
  private loading: Promise<void> | null = null;
  private artifacts: ArtifactReader;
  private skills: Sources["skills"] | null = null;

  constructor(
    readonly client: DaemonClient,
    readonly projectId: string,
  ) {
    this.artifacts = new ArtifactReader(client, projectId);
  }

  path(rest: string): string {
    return `/projects/${encodeURIComponent(this.projectId)}/${rest}`;
  }

  get busy(): boolean {
    return this.listeners.size + this.watchers.size > 0 || this.autopilot;
  }

  async current(): Promise<WireSnapshot> {
    this.lastUsed = Date.now();
    await this.load();
    return this.snapshot!;
  }

  private load(): Promise<void> {
    this.loading ??= this.start().catch((e) => {
      this.loading = null;
      throw e;
    });
    return this.loading;
  }

  private async start(): Promise<void> {
    for (;;) {
      const batch = await this.client.events(this.projectId, this.feed.lastSeq, 20_000);
      for (const ev of batch) this.feed.add(ev);
      if (batch.length < 20_000) break;
    }
    await this.rebuild();
    const { signal } = this.abort;
    void this.client.follow(
      this.projectId,
      this.feed.lastSeq,
      (ev) => {
        if (signal.aborted) return;
        if (this.feed.add(ev)) this.stateDirty = true;
        if (ev.type === "project.phase_changed" || ev.type === "meeting.ended") this.docsDirty = true;
        this.schedule();
      },
      { signal },
    );
  }

  /** After a fork-restart the event log goes back in time: forget everything and read it again. */
  async reload(): Promise<void> {
    this.abort.abort();
    this.abort = new AbortController();
    this.feed = new ProjectFeed();
    this.artifacts = new ArtifactReader(this.client, this.projectId);
    this.loading = null;
    this.stateDirty = true;
    this.docsDirty = true;
    await this.load();
  }

  /** Something changed that no event announces (a document was edited, a team seat changed). */
  touch(): void {
    this.stateDirty = true;
    this.docsDirty = true;
    if (this.snapshot) this.schedule();
  }

  private schedule(): void {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      void this.rebuild().catch(() => undefined);
    }, REBUILD_MS);
  }

  private rebuild(): Promise<void> {
    if (this.building) {
      // A build is running on older data: go again once it ends.
      return this.building.then(() => this.schedule());
    }
    this.building = this.build().finally(() => {
      this.building = null;
    });
    return this.building;
  }

  private async build(): Promise<void> {
    const feed = this.feed;
    if (this.stateDirty || !this.sources) {
      this.stateDirty = false;
      try {
        const [state, overview, approvals] = await Promise.all([
          this.client.get<ProjectState>(this.path("state")),
          this.client.get<Overview>(this.path("overview")),
          this.client.get<ApprovalView[]>(this.path("approvals")),
        ]);
        this.skills ??= await this.client.get<Sources["skills"]>("/skills");
        let artifacts = this.sources?.artifacts ?? [];
        if (this.docsDirty || DOC_PHASES.has(state.project.phase)) {
          this.docsDirty = false;
          artifacts = await this.artifacts.read(feed);
        }
        this.sources = { state, overview, approvals, skills: this.skills, artifacts, feed };
      } catch (e) {
        this.stateDirty = true;
        this.docsDirty = true;
        throw e;
      }
    }
    if (feed !== this.feed) return;
    const next = buildSnapshot({ ...this.sources, feed }, this.notes);
    const before = this.snapshot;
    const changes = before ? (diffSnapshots(before, next) ?? everything(next)) : [];
    if (changes.length) this.version++;
    next.version = this.version;
    this.snapshot = next;
    this.emit(changes);
    for (const w of this.watchers) w();
  }

  private emit(changes: Change[]): void {
    const occurredAt = new Date().toISOString();
    changes.forEach((c, i) => {
      const eventId = `${this.projectId}-${this.boot}-${this.version}-${i}`;
      const ev: WireEvent = { eventId, workspaceId: this.projectId, occurredAt, version: this.version, ...c };
      for (const l of this.listeners) l(ev);
    });
  }
  private readonly boot = Date.now().toString(36);

  /** Something the SME said that the daemon does not log as an event: keep it in the story. */
  note(meetId: string, text: string): void {
    const ts = Date.now();
    const id = `n-${ts}-${this.notes.length}`;
    this.notes.push({ ts, message: { id, meetId, senderId: SME_ID, senderName: "You", text, timestamp: clock(ts) } });
    this.schedule();
  }

  subscribe(l: (ev: WireEvent) => void): () => void {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
      this.lastUsed = Date.now();
    };
  }

  /** Called after every rebuild (standup streams, autopilot). */
  watch(w: () => void): () => void {
    this.watchers.add(w);
    return () => {
      this.watchers.delete(w);
      this.lastUsed = Date.now();
    };
  }

  close(): void {
    this.abort.abort();
    if (this.timer) clearTimeout(this.timer);
  }
}

/** Hubs by project; one nobody has looked at for ten minutes is dropped. */
export class HubRegistry {
  private readonly hubs = new Map<string, WorkspaceHub>();
  private readonly sweep: ReturnType<typeof setInterval>;

  constructor(
    private readonly client: DaemonClient,
    private readonly onCreate: (hub: WorkspaceHub) => void = () => undefined,
    idleMs = 600_000,
  ) {
    this.sweep = setInterval(() => {
      for (const [id, h] of this.hubs)
        if (!h.busy && Date.now() - h.lastUsed > idleMs) {
          h.close();
          this.hubs.delete(id);
        }
    }, 60_000);
    this.sweep.unref?.();
  }

  get(id: string): WorkspaceHub {
    let hub = this.hubs.get(id);
    if (!hub) {
      hub = new WorkspaceHub(this.client, id);
      this.hubs.set(id, hub);
      this.onCreate(hub);
    }
    return hub;
  }

  peek(id: string): WorkspaceHub | undefined {
    return this.hubs.get(id);
  }

  close(): void {
    clearInterval(this.sweep);
    for (const h of this.hubs.values()) h.close();
    this.hubs.clear();
  }
}
