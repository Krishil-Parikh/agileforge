// HTTP helpers for the gateway: who may talk to it, error bodies, server-sent events, and the built web app.
import { existsSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";

const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]"]);
const hostname = (host: string) => host.replace(/:\d+$/, "");

export function problem(status: number, message: string): Response {
  return Response.json({ error: { message } }, { status });
}

/**
 * The gateway holds the daemon's token, so any page the browser has open could drive the team through it. Only this
 * machine's own name is served (a rebound DNS name is not), and a request that changes something, or comes from a
 * page, must come from a page this gateway (or the local dev server) served.
 */
export function refuse(req: Request): Response | null {
  if (!LOCAL.has(hostname(req.headers.get("host") ?? ""))) return problem(403, "This address is not served.");
  const origin = req.headers.get("origin");
  if (origin) {
    const host = URL.canParse(origin) ? hostname(new URL(origin).host) : "";
    if (!LOCAL.has(host)) return problem(403, "Requests from other sites are not accepted.");
  } else if (req.headers.get("sec-fetch-site") === "cross-site" && req.headers.get("sec-fetch-mode") !== "navigate")
    return problem(403, "Requests from other sites are not accepted.");
  // A cross-site form can only send these three types without asking first; JSON is the only body accepted here.
  if (req.method !== "GET" && req.method !== "HEAD") {
    const type = req.headers.get("content-type") ?? "";
    if (type && !type.startsWith("application/json")) return problem(415, "Send JSON.");
  }
  return null;
}

/** A long-lived event stream with a heartbeat. `start` returns its own cleanup. */
export function sse(
  signal: AbortSignal,
  start: (send: (chunk: string) => void, close: () => void) => () => void,
): Response {
  const enc = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      let closed = false;
      let cleanup: (() => void) | null = null;
      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(beat);
        cleanup?.();
        try {
          c.close();
        } catch {}
      };
      const send = (chunk: string) => {
        if (!closed) c.enqueue(enc.encode(chunk));
      };
      const beat = setInterval(() => send(": ping\n\n"), 15_000);
      stop = close;
      signal.addEventListener("abort", close);
      send("retry: 2000\n\n");
      cleanup = start(send, close);
      if (closed) cleanup();
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

/** Files of the built web app; anything that is not a file is the app itself (it routes in the browser). */
export function staticFile(dist: string, pathname: string): Response {
  const index = join(dist, "index.html");
  if (!existsSync(index))
    return new Response("The web app is not built yet. Run: bun run web:build\n", { status: 503 });
  const file = normalize(join(dist, decodeURIComponent(pathname)));
  const inside = file.startsWith(normalize(dist) + sep);
  if (inside && extname(file) && existsSync(file)) {
    const forever = file.includes(`${sep}assets${sep}`);
    return new Response(Bun.file(file), {
      headers: { "cache-control": forever ? "public, max-age=31536000, immutable" : "no-cache" },
    });
  }
  if (extname(pathname)) return new Response("Not found", { status: 404 });
  return new Response(Bun.file(index), { headers: { "cache-control": "no-cache" } });
}
