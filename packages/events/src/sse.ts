// Adapted from anomalyco/opencode@7f513b15b7:packages/server/src/event-feed.ts —
// Effect/Queue replaced with a plain bounded array per subscriber; added DB backfill (`after` seq),
// project + type filtering, SSE `id:` lines for Last-Event-ID resume, and heartbeats.
import type { EventLog } from "./log.ts";
import type { AnyEvent } from "./types.ts";

export const SUBSCRIBER_CAPACITY = 4096;

export function frame(ev: AnyEvent): string {
  return `id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`;
}

export interface SseOptions {
  projectId: string;
  after: number;
  types?: readonly string[];
  capacity?: number;
  heartbeatMs?: number;
  signal?: AbortSignal;
}

/**
 * Builds a `text/event-stream` Response: replays stored events after `after`, then streams live ones.
 * A subscriber that falls more than `capacity` events behind is disconnected (it reconnects and backfills),
 * which is OpenCode's overflow rule — one slow client never stalls the daemon.
 */
export function sseResponse(log: EventLog, opts: SseOptions): Response {
  const capacity = opts.capacity ?? SUBSCRIBER_CAPACITY;
  const types = opts.types?.length ? new Set(opts.types) : undefined;
  const accept = (ev: AnyEvent) => ev.projectId === opts.projectId && (!types || types.has(ev.type));
  const enc = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let last = opts.after;
      let closed = false;
      const queue: AnyEvent[] = [];
      const close = () => {
        if (closed) return;
        closed = true;
        cleanup();
        try {
          controller.close();
        } catch {}
      };
      const push = (ev: AnyEvent) => {
        if (closed || ev.seq <= last || !accept(ev)) return;
        last = ev.seq;
        controller.enqueue(enc.encode(frame(ev)));
      };
      // Live events that arrive during backfill are queued, then drained in order.
      let backfilling = true;
      const unsubscribe = log.subscribe((ev) => {
        if (backfilling) {
          if (queue.length >= capacity) return close();
          queue.push(ev);
        } else if ((controller.desiredSize ?? 1) < -capacity) {
          close();
        } else push(ev);
      });
      const hb = setInterval(
        () => !closed && controller.enqueue(enc.encode(": hb\n\n")),
        opts.heartbeatMs ?? 15000,
      );
      cleanup = () => {
        unsubscribe();
        clearInterval(hb);
      };
      opts.signal?.addEventListener("abort", close);
      controller.enqueue(enc.encode(": connected\n\n"));
      for (;;) {
        const batch = log.after(opts.projectId, last, 1000);
        for (const ev of batch) push(ev);
        if (batch.length < 1000) break;
      }
      backfilling = false;
      for (const ev of queue.splice(0)) push(ev);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}

/** Parses an SSE byte stream into events (used by the TUI, CLI `tail` and tests). */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<AnyEvent> {
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = block
        .split("\n")
        .filter((l) => l.startsWith("data: "))
        .map((l) => l.slice(6))
        .join("\n");
      if (data) yield JSON.parse(data) as AnyEvent;
    }
  }
}
