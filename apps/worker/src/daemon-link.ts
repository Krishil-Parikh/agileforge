// Worker → daemon channel. The daemon is the single writer of control.sqlite (TA §23), so workers send their
// events and ledger mirror rows over loopback HTTP, batched, with a per-worker token.
import type { EventInput, EventType } from "@agileforge/events";
import type { LedgerRecord } from "@agileforge/harness";
import type { PromotionOutcome, Proposal } from "@agileforge/memory";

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

  private async post<T>(path: string, body: unknown): Promise<T> {
    const r = await fetch(this.url(path), { method: "POST", headers: this.headers(), body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as { data?: T; error?: { message?: string } };
    if (!r.ok) throw new Error(j.error?.message ?? `${path} failed: ${r.status}`);
    return j.data as T;
  }

  /** Promotion request (TA §13.4); the daemon dedupes, checks conflicts and accepts or routes for review. */
  propose(p: Proposal): Promise<PromotionOutcome> {
    return this.post("/memory/propose", p);
  }

  /** Read-only DuckDB query, executed by the daemon. */
  datasetQuery(dataset: string, sql: string): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
    return this.post("/datasets/query", { dataset, sql });
  }

  /** Contract ledger bridge (P10-06): the daemon owns the ledger and the negotiation. */
  contracts<T>(action: string, payload: Record<string, unknown>): Promise<T> {
    return this.post<T>("/contracts", { action, ...payload });
  }

  /** Integration mode bridge (P10-13): continue the stopped rebase in this agent's worktree. */
  integration(action: "continue"): Promise<{
    status: "rebased" | "conflicts" | "unresolved" | "not_integrating";
    report: string;
  }> {
    return this.post("/integration", { action });
  }

  /** Advisor bridge (P11-05/06): daemon-side budget + repeat check (`admit`) and the advisor_calls record. */
  advisor<T>(action: "admit" | "record", payload: Record<string, unknown>): Promise<T> {
    return this.post<T>("/advisor", { action, ...payload });
  }

  /** request_human (P11-06): a custom_guidance approval; resolves with the SME's decision and note. */
  async askHuman(title: string, payload: Record<string, unknown>): Promise<{ status: string; answer: string | null }> {
    const r = await fetch(this.url("/approvals/wait"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ agentId: this.env.agentId, kind: "custom_guidance", title, payload }),
      timeout: false,
    } as RequestInit).catch(() => null);
    if (!r?.ok) return { status: "error", answer: null };
    const j = (await r.json()) as { data?: { status?: string; response?: Record<string, unknown> | null } };
    const resp = j.data?.response ?? null;
    const answer = resp ? String(resp.text ?? resp.note ?? resp.option ?? resp.choice ?? "") || null : null;
    return { status: j.data?.status ?? "error", answer };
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
