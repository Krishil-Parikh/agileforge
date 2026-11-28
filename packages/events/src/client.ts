// Typed HTTP client for the daemon API (TA §26), shared by the TUI, the CLI and tests.
// Live events: SSE with resume from the last seen seq and exponential backoff (TA §25.3).
import { authHeaders, type Endpoint } from "./service.ts";
import { readSse } from "./sse.ts";
import type { AnyEvent } from "./types.ts";

export class DaemonError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "DaemonError";
  }
}

export class DaemonClient {
  /**
   * The daemon may be restarted (code update, setup) on a new port with a new token; a long-lived client re-reads
   * service.json instead of retrying a dead address forever (live run: `tail` went silent after a restart).
   */
  constructor(
    public endpoint: Endpoint,
    private readonly rediscover: () => Promise<Endpoint | undefined> = async () => undefined,
  ) {}

  private async req<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const r = await fetch(new URL(path, this.endpoint.url), {
      method,
      headers: { ...authHeaders(this.endpoint), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
    const text = await r.text();
    const parsed = text ? safeJson(text) : undefined;
    if (!r.ok) {
      const msg = (parsed as { error?: { message?: string } } | undefined)?.error?.message ?? (text || r.statusText);
      throw new DaemonError(r.status, `${method} ${path} → ${r.status}: ${msg}`, parsed);
    }
    return (parsed as { data?: T } | undefined)?.data ?? (parsed as T);
  }

  get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return this.req<T>("GET", path, undefined, signal);
  }
  post<T>(path: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
    return this.req<T>("POST", path, body, signal);
  }
  delete<T>(path: string): Promise<T> {
    return this.req<T>("DELETE", path);
  }

  /** Missed events after `after` (backfill). */
  events(projectId: string, after: number, limit = 5000): Promise<AnyEvent[]> {
    return this.get(`/projects/${encodeURIComponent(projectId)}/events?after=${after}&limit=${limit}`);
  }

  /**
   * Follows a project's live events forever (until `signal` aborts), reconnecting with backoff and resuming
   * from the last delivered seq. `onState` reports connection state for the OFFLINE badge.
   */
  async follow(
    projectId: string,
    after: number,
    onEvent: (ev: AnyEvent) => void,
    opts: { signal?: AbortSignal; onState?: (s: "online" | "offline") => void } = {},
  ): Promise<void> {
    let last = after;
    let delay = 250;
    while (!opts.signal?.aborted) {
      try {
        const r = await fetch(
          new URL(`/projects/${encodeURIComponent(projectId)}/stream?after=${last}`, this.endpoint.url),
          {
            headers: authHeaders(this.endpoint),
            ...(opts.signal ? { signal: opts.signal } : {}),
            // Live streams stay open indefinitely; reconnect logic handles drops.
            timeout: false,
          } as RequestInit,
        );
        if (!r.ok || !r.body) throw new Error(`stream ${r.status}`);
        opts.onState?.("online");
        delay = 250;
        for await (const ev of readSse(r.body)) {
          if (ev.seq <= last) continue;
          last = ev.seq;
          onEvent(ev);
        }
      } catch {
        if (opts.signal?.aborted) return;
      }
      opts.onState?.("offline");
      await new Promise((res) => setTimeout(res, delay));
      const fresh = await this.rediscover().catch(() => undefined);
      if (fresh && (fresh.url !== this.endpoint.url || fresh.token !== this.endpoint.token)) {
        this.endpoint = fresh;
        delay = 250;
      }
      delay = Math.min(10_000, delay * 2);
    }
  }
}

function safeJson(t: string): unknown {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}
