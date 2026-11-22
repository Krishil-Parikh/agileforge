// Worker → daemon channel. The daemon is the single writer of control.sqlite (TA §23), so workers send their
// events and ledger mirror rows over loopback HTTP, batched, with a per-worker token.
import type { EventInput, EventType } from "@agileforge/events";
import type { LedgerRecord } from "@agileforge/harness";

export interface WorkerEnv {
  daemonUrl: string;
  token: string;
  projectId: string;
  agentId: string;
}

export class DaemonLink {
  private queue: EventInput<EventType>[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<void> = Promise.resolve();

  constructor(private readonly env: WorkerEnv) {}

  private headers() {
    return { authorization: `Bearer ${this.env.token}`, "content-type": "application/json" };
  }

  private url(path: string) {
    return `${this.env.daemonUrl}/internal/projects/${encodeURIComponent(this.env.projectId)}${path}`;
  }

  /** Queue an event; flushed within 50 ms (tool output is chatty, so batching matters). */
  event(ev: EventInput<EventType>): void {
    this.queue.push({ ...ev, agentId: ev.agentId ?? this.env.agentId });
    if (!this.timer) this.timer = setTimeout(() => void this.flush(), 50);
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const batch = this.queue.splice(0);
    if (!batch.length) return this.inflight;
    this.inflight = this.inflight.then(() =>
      fetch(this.url("/events"), { method: "POST", headers: this.headers(), body: JSON.stringify({ events: batch }) })
        .then(() => undefined)
        .catch(() => {
          this.queue.unshift(...batch); // retried on the next flush
        }),
    );
    return this.inflight;
  }

  /** Mirrors a ledger record into tool_executions (TA §9.4). Awaited: IN_FLIGHT must land before execution. */
  async ledger(r: LedgerRecord): Promise<void> {
    await fetch(this.url("/tool-executions"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ agentId: this.env.agentId, record: r }),
    }).catch(() => {});
  }

  async register(a2aUrl: string, pid: number, sandbox?: unknown): Promise<void> {
    const r = await fetch(`${this.env.daemonUrl}/internal/workers/register`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ projectId: this.env.projectId, agentId: this.env.agentId, url: a2aUrl, pid, sandbox }),
    });
    if (!r.ok) throw new Error(`worker registration failed: ${r.status}`);
  }

  /** Raises an approval and waits for the human's answer (TA §9.2 step 4.2: only this agent pauses). */
  async ask(kind: string, title: string, payload: Record<string, unknown>): Promise<boolean> {
    const r = await fetch(this.url("/approvals/wait"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ agentId: this.env.agentId, kind, title, payload }),
      // Waits for a human; no client-side timeout.
      timeout: false,
    } as RequestInit).catch(() => null);
    if (!r?.ok) return false;
    const j = (await r.json()) as { data?: { status?: string } };
    return j.data?.status === "approved";
  }
}
