// The web app's only server: static files, the workspace contract, the standup API, and a proxy to the daemon.
import { resolve } from "node:path";
import { type DaemonClient, DaemonError, type Endpoint } from "@agileforge/events";
import { problem, refuse, sse, staticFile } from "./http.ts";
import { proxy } from "./proxy.ts";
import { standupRoute } from "./standup/routes.ts";
import { toolsRoute } from "./tools.ts";
import { attachAutopilot } from "./workspace/autopilot.ts";
import { CommandError, execute } from "./workspace/commands.ts";
import { HubRegistry } from "./workspace/hub.ts";
import { memoryGraph, memorySearch } from "./workspace/memory.ts";

export const DEFAULT_PORT = 4600;
export const WEB_DIST = resolve(import.meta.dir, "..", "..", "web", "dist");

export interface GatewayOptions {
  client: DaemonClient;
  port?: number;
  dist?: string;
  /** Stops the daemon and starts it again (new model settings load at start). */
  restart?: () => Promise<Endpoint>;
}

export function serveGateway({ client, port = DEFAULT_PORT, dist = WEB_DIST, restart }: GatewayOptions) {
  const hubs = new HubRegistry(client, attachAutopilot);

  async function workspace(req: Request, id: string, rest: string[], url: URL): Promise<Response> {
    const hub = hubs.get(id);
    const q = url.searchParams;
    const scope = q.get("scope") || "project";
    if (rest[0] === "standup") return standupRoute(hub, req, rest.slice(1), url);
    if (rest[0] === "commands" && req.method === "POST")
      return Response.json(await execute(hub, (await req.json().catch(() => ({}))) as Record<string, unknown>));
    if (req.method !== "GET") return problem(405, "Method not allowed");
    switch (rest.join("/")) {
      case "snapshot":
        return Response.json(await hub.current());
      case "events":
        await hub.current();
        return sse(req.signal, (send) => hub.subscribe((ev) => send(`data: ${JSON.stringify(ev)}\n\n`)));
      case "memory":
        return Response.json(await memoryGraph(client, id, scope, Number(q.get("limit") ?? 200) || 200));
      case "memory/search":
        return Response.json(await memorySearch(client, id, scope, q.get("q") ?? "", Number(q.get("k") ?? 12) || 12));
    }
    return problem(404, "Not found");
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 0,
    async fetch(req) {
      const refused = refuse(req);
      if (refused) return refused;
      const url = new URL(req.url);
      const [, area, id, ...rest] = url.pathname.split("/");
      try {
        if (area === "api") {
          const res = await proxy(client, req, url.pathname.slice(4) || "/", url.search);
          if (req.method !== "GET" && res.ok && id === "projects" && rest[0]) {
            const hub = hubs.peek(decodeURIComponent(rest[0]));
            if (rest[1] === "restart" && !rest[2]) await hub?.reload();
            else hub?.touch();
          }
          return res;
        }
        if (area === "workspace" && id) return await workspace(req, decodeURIComponent(id), rest, url);
        if (area === "gw" && id === "restart" && req.method === "POST") {
          if (!restart) return problem(501, "Run `virtualpod daemon restart` in a terminal.");
          client.endpoint = await restart();
          return Response.json({ data: { restarted: true } });
        }
        if (area === "gw") return await toolsRoute(client, req, [id, ...rest].join("/"), url);
        return staticFile(dist, url.pathname);
      } catch (e) {
        if (e instanceof CommandError) return problem(e.status, e.message);
        if (e instanceof DaemonError) {
          const detail = (e.body as { error?: { message?: string } } | undefined)?.error?.message;
          return problem(e.status, detail ?? e.message);
        }
        return problem(502, e instanceof Error ? e.message : String(e));
      }
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop() {
      hubs.close();
      return server.stop(true);
    },
  };
}
