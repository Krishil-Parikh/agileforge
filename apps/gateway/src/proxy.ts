// /api/* → the daemon, with its token added here so the browser never sees it. Owner: apps/gateway.
import { authHeaders, type DaemonClient, discover } from "@agileforge/events";
import { problem } from "./http.ts";

/** Worker-only routes, raw model access and stopping the service are not part of the web app. */
const CLOSED = /^\/(internal|llm|shutdown)(\/|$)/;

/**
 * The daemon address for `path`, or null when it is closed. The path is set on a fixed origin, never resolved against
 * it: `new URL("//elsewhere/x", base)` is another host, and the daemon's token would be sent there.
 */
export function daemonUrl(client: DaemonClient, path: string, search: string): URL | null {
  if (!/^\/[^/\\]/.test(path)) return null;
  const url = new URL(client.endpoint.url);
  url.pathname = path;
  url.search = search;
  let plain = url.pathname;
  try {
    plain = decodeURIComponent(plain);
  } catch {
    return null;
  }
  return CLOSED.test(plain.replace(/\/+/g, "/")) ? null : url;
}

export async function proxy(client: DaemonClient, req: Request, path: string, search: string): Promise<Response> {
  const target = daemonUrl(client, path, search);
  if (!target) return problem(404, "Not found");
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
  const send = () => {
    const headers: Record<string, string> = { ...authHeaders(client.endpoint) };
    for (const h of ["content-type", "accept", "last-event-id"]) {
      const v = req.headers.get(h);
      if (v) headers[h] = v;
    }
    return fetch(daemonUrl(client, path, search)!, {
      method: req.method,
      headers,
      signal: req.signal,
      timeout: false,
      ...(body ? { body } : {}),
    } as RequestInit);
  };
  let res: Response;
  try {
    res = await send();
    if (res.status === 401) throw new Error("stale token");
  } catch (e) {
    if (req.signal.aborted) return problem(499, "Closed");
    // The daemon was restarted: find it again. A request that may have been received is only repeated when it reads.
    const fresh = await discover();
    if (!fresh) return problem(502, "The AgileForge service is not running.");
    const moved = fresh.url !== client.endpoint.url || fresh.token !== client.endpoint.token;
    client.endpoint = fresh;
    if (!moved && req.method !== "GET") return problem(502, `The AgileForge service did not answer: ${String(e)}`);
    res = await send();
  }
  const headers = new Headers();
  for (const h of ["content-type", "content-disposition", "cache-control"]) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new Response(res.body, { status: res.status, headers });
}
