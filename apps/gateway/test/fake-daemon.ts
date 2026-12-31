// A daemon stand-in: serves canned project data and records what the gateway asks it to do.
import { type AnyEvent, DaemonClient, frame } from "@agileforge/events";

export interface Call {
  method: string;
  path: string;
  body: unknown;
  auth: string | null;
}

export const PROJECT = "prj_test";
let seq = 0;
export const ev = (type: string, payload: unknown, agentId: string | null = null, taskId: string | null = null) =>
  ({
    seq: ++seq,
    ts: 1_800_000_000_000 + seq * 1000,
    type,
    payload,
    agentId,
    taskId,
    projectId: PROJECT,
    timelineId: "t",
  }) as unknown as AnyEvent;

export function fakeDaemon(initial: AnyEvent[], over: { phase?: string; started?: boolean; tasks?: unknown[] } = {}) {
  const calls: Call[] = [];
  const events = [...initial];
  const approvals: Record<string, unknown>[] = [];
  const project = { id: PROJECT, name: "demo", phase: over.phase ?? "sprint_active", paused: false };
  const overview = { started: over.started ?? true, createdAt: 0, wizard: null, sprints: [] as unknown[] };
  const agent = (id: string, role: string, displayName: string) => ({
    id,
    role,
    displayName,
    lane: role === "developer" ? "backend" : null,
    mode: "build",
    status: "idle",
    skills: [],
    taskId: null,
    contextPct: 0,
  });
  const agents = [agent("sm-01", "scrum_master", "Scrum Master"), agent("dev-01", "developer", "Dev One")];
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const enc = new TextEncoder();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const text = await req.text();
      calls.push({
        method: req.method,
        path: url.pathname + url.search,
        body: text ? JSON.parse(text) : null,
        auth: req.headers.get("authorization"),
      });
      const rest = url.pathname.replace(`/projects/${PROJECT}/`, "");
      if (req.method !== "GET") return Response.json({ data: { ok: true } });
      if (rest === "stream") {
        const after = Number(url.searchParams.get("after"));
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              streams.add(c);
              c.enqueue(enc.encode(": hi\n\n"));
              for (const e of events) if (e.seq > after) c.enqueue(enc.encode(frame(e)));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      const data: Record<string, unknown> = {
        state: {
          project,
          agents,
          tasks: over.tasks ?? [],
          approvals: [],
          checkpoints: [],
          lastSeq: events.at(-1)?.seq ?? 0,
        },
        overview,
        approvals,
        events: events.filter((e) => e.seq > Number(url.searchParams.get("after"))),
        "/skills": [{ name: "api", description: "APIs" }],
      };
      if (rest in data) return Response.json({ data: data[rest] });
      return Response.json({ error: { message: `no ${rest}` } }, { status: 404 });
    },
  });
  return {
    client: new DaemonClient({ url: `http://127.0.0.1:${server.port}`, token: "secret-token" }),
    calls,
    approvals,
    project,
    posts: () => calls.filter((c) => c.method === "POST"),
    push(e: AnyEvent) {
      events.push(e);
      for (const c of streams) c.enqueue(enc.encode(frame(e)));
    },
    stop: () => server.stop(true),
  };
}
