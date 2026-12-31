// Daemon HTTP API (TA §26). Binds 127.0.0.1 only; every request needs the bearer token from service.json.
import { type CreateProjectInput, PROTOCOL_VERSION, sseResponse } from "@agileforge/events";
import { type DirectLLM, handleProxyRequest } from "@agileforge/llm";
import type { Embedder } from "@agileforge/memory";
import {
  effectiveBudgets,
  type LifecycleDriver,
  type ProjectHub,
  projectState,
  recoveryInfo,
  requestApproval,
  resolveApproval,
  summary,
  takeCheckpoint,
} from "@agileforge/orchestrator";
import { AppError } from "@agileforge/shared";
import { z } from "zod";
import { a2aRoutes } from "./a2a-routes.ts";
import { actionsRoutes } from "./actions-api.ts";
import { advisorRoutes } from "./advisor-api.ts";
import { contractApiRoutes } from "./contract-api.ts";
import { costsRoutes } from "./costs-api.ts";
import { diffsRoutes } from "./diffs-api.ts";
import { documentsRoutes } from "./documents.ts";
import { durabilityRoutes } from "./durability.ts";
import { envReport } from "./env-report.ts";
import { fail, HttpRouter, json, notImplemented } from "./http.ts";
import { integrationApiRoutes } from "./integration-api.ts";
import { internalRoutes, type Who } from "./internal.ts";
import { meetingRoutes } from "./meetings.ts";
import { memoryRoutes } from "./memory.ts";
import { oversightRoutes } from "./oversight-api.ts";
import { overviewRoutes } from "./overview-api.ts";
import { setupRoutes } from "./setup-api.ts";
import { taskControlRoutes } from "./task-control.ts";
import { teamRoutes } from "./team-api.ts";
import { tracesRoutes } from "./traces-api.ts";
import type { WorkerSupervisor } from "./workers.ts";

export interface DaemonContext {
  hub: ProjectHub;
  llm: DirectLLM;
  token: string;
  /** Per-worker tokens: accepted on /llm/* and /internal/* only, scoped to one project + agent. */
  workerTokens: Map<string, Who>;
  supervisor: WorkerSupervisor;
  /** Runs lifecycle phases (initializing → preflight → ingesting → …) for started projects. */
  driver: LifecycleDriver;
  /** Embeddings for memory retrieval (null vectors under no_embeddings). */
  embedder?: Embedder;
  version: string;
  startedAt: number;
  shutdown: () => void;
  /** Hook for the orchestrator: called after a project is created. */
  onProjectCreated?: (id: string) => void;
  /** Extra routes registered by later phases (orchestrator control, approvals, …). */
  extend?: (r: HttpRouter) => void;
}

const CreateProject = z.object({
  name: z.string().min(1).max(120),
  problemStatement: z.string().min(1).max(200_000),
  source: z.discriminatedUnion("type", [
    z.object({ type: z.literal("greenfield") }),
    z.object({ type: z.literal("github_url"), url: z.string().url() }),
    z.object({ type: z.literal("local_dir"), path: z.string().min(1) }),
  ]),
  workspaceMode: z.enum(["isolated", "in_place"]).default("isolated"),
  documents: z.array(z.string()).default([]),
  datasets: z.array(z.string()).default([]),
  constraints: z.string().default(""),
  budgetUsd: z.number().positive().optional(),
  maxDevelopers: z.number().int().min(1).max(4).optional(),
});

export function buildRouter(ctx: DaemonContext): HttpRouter {
  const r = new HttpRouter();

  r.get("/health", () =>
    Response.json({ ok: true, pid: process.pid, protocol: PROTOCOL_VERSION, version: ctx.version }),
  );
  r.post("/shutdown", () => {
    setTimeout(ctx.shutdown, 10);
    return json({ stopping: true });
  });

  r.get("/env", async (_q, _p, url) => json(await envReport(ctx.llm, { fresh: url.searchParams.has("fresh") })));

  r.get("/projects", () =>
    json(
      ctx.hub
        .all()
        .map((rt) => summary(rt, recoveryInfo(rt), effectiveBudgets(rt, ctx.llm.config.budgets).project_usd)),
    ),
  );
  r.post("/projects", async (req) => {
    const input = CreateProject.parse(await req.json()) as CreateProjectInput & {
      workspaceMode: "isolated" | "in_place";
    };
    const rt = ctx.hub.create({
      name: input.name,
      problemStatement: input.problemStatement,
      sourceType: input.source.type,
      sourceUri:
        input.source.type === "github_url"
          ? input.source.url
          : input.source.type === "local_dir"
            ? input.source.path
            : null,
      workspaceMode: input.workspaceMode,
      ...(input.source.type === "local_dir" && input.workspaceMode === "in_place"
        ? { repoPath: input.source.path }
        : {}),
    });
    rt.tx(() => {
      rt.store.run("INSERT OR REPLACE INTO project_inputs (key, value_json) VALUES ('wizard', $v)", {
        v: JSON.stringify(input),
      });
    });
    ctx.onProjectCreated?.(rt.id);
    return json(summary(rt, undefined, effectiveBudgets(rt, ctx.llm.config.budgets).project_usd), 201);
  });

  r.get("/projects/:id/state", (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    return json(projectState(rt, recoveryInfo(rt), effectiveBudgets(rt, ctx.llm.config.budgets).project_usd));
  });
  r.get("/projects/:id/events", (_q, p, url) => {
    const rt = ctx.hub.get(p.id!);
    const after = Number(url.searchParams.get("after") ?? 0);
    const limit = Math.min(50_000, Number(url.searchParams.get("limit") ?? 5000));
    return json(rt.log.after(rt.id, after, limit));
  });
  r.get("/projects/:id/stream", (req, p, url) => {
    const rt = ctx.hub.get(p.id!);
    const after = Number(url.searchParams.get("after") ?? req.headers.get("last-event-id") ?? 0);
    const types = url.searchParams.get("types")?.split(",").filter(Boolean);
    return sseResponse(rt.log, { projectId: rt.id, after, signal: req.signal, ...(types ? { types } : {}) });
  });

  const nudgeIfStarted = (rt: Parameters<typeof ctx.driver.advance>[0]) => {
    const started = rt.store.get<{ value_json: string }>("SELECT value_json FROM project_inputs WHERE key='started'");
    if (started) void ctx.driver.advance(rt).catch(() => undefined);
  };
  internalRoutes(r, {
    hub: ctx.hub,
    supervisor: ctx.supervisor,
    who: (req) => ctx.workerTokens.get((req.headers.get("authorization") ?? "").replace(/^Bearer /, "")),
    // Approvals resume waiting lifecycle phases — but only for projects that were ever started (a plain
    // /tasks/run project must not get its lifecycle advanced by an unrelated approval card).
    nudge: nudgeIfStarted,
  });
  // Resume must re-drive the paused phase (live run: bt-live sat at kickoff forever after `resume`).
  durabilityRoutes(r, { hub: ctx.hub, supervisor: ctx.supervisor, nudge: nudgeIfStarted });
  meetingRoutes(r, { getRt: (id) => ctx.hub.get(id) });
  a2aRoutes(r, {
    hub: ctx.hub,
    supervisor: ctx.supervisor,
    who: (req) => ctx.workerTokens.get((req.headers.get("authorization") ?? "").replace(/^Bearer /, "")),
  });
  contractApiRoutes(r, {
    hub: ctx.hub,
    llm: ctx.llm,
    nudge: (rt) => void ctx.driver.advance(rt).catch(() => undefined),
    who: (req) => {
      const t = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      return ctx.workerTokens.get(t);
    },
  });
  integrationApiRoutes(r, {
    hub: ctx.hub,
    who: (req) => ctx.workerTokens.get((req.headers.get("authorization") ?? "").replace(/^Bearer /, "")),
  });
  advisorRoutes(r, {
    hub: ctx.hub,
    who: (req) => ctx.workerTokens.get((req.headers.get("authorization") ?? "").replace(/^Bearer /, "")),
    budgets: (rt) => effectiveBudgets(rt, ctx.llm.config.budgets),
  });
  actionsRoutes(r, {
    hub: ctx.hub,
    llm: ctx.llm,
    nudge: (rt) => void ctx.driver.advance(rt).catch(() => undefined),
    steer: (projectId, agentId, text) => ctx.supervisor.steer(projectId, agentId, text, false),
  });
  costsRoutes(r, { hub: ctx.hub, defaults: () => ctx.llm.config.budgets });
  diffsRoutes(r, { hub: ctx.hub });
  oversightRoutes(r, {
    hub: ctx.hub,
    budgets: (rt) => effectiveBudgets(rt, ctx.llm.config.budgets),
    steer: (projectId, agentId, text) => ctx.supervisor.steer(projectId, agentId, text, false),
  });
  taskControlRoutes(r, {
    hub: ctx.hub,
    supervisor: ctx.supervisor,
    nudge: (rt) => void ctx.driver.advance(rt).catch(() => undefined),
  });
  teamRoutes(r, { getRt: (id) => ctx.hub.get(id), nudge: (rt) => void ctx.driver.advance(rt).catch(() => undefined) });
  tracesRoutes(r, { hub: ctx.hub });
  overviewRoutes(r, { hub: ctx.hub });
  setupRoutes(r);
  documentsRoutes(r, {
    getRt: (id) => ctx.hub.get(id),
    approval: (rt, kind, title, payload) =>
      requestApproval(rt, { kind: kind as never, title, payload: payload as never }).id,
    checkpoint: async (rt, kind, label) => (await takeCheckpoint(rt, kind, label)).id,
    nudge: (rt) => void ctx.driver.advance(rt).catch(() => undefined),
    closeApprovals: (rt, kind, reason) => {
      for (const a of rt.repos.pendingApprovals(rt.id))
        if (a.kind === kind) resolveApproval(rt, a.id, { status: "skipped", response: { reason } });
    },
  });
  memoryRoutes(r, {
    hub: ctx.hub,
    driver: ctx.driver,
    ...(ctx.embedder ? { embedder: ctx.embedder } : {}),
    who: (req) => ctx.workerTokens.get((req.headers.get("authorization") ?? "").replace(/^Bearer /, "")),
  });
  // Wizard "Start": begin the lifecycle (preflight → ingestion → …). Idempotent; returns the phase reached so far.
  r.post("/projects/:id/start", async (req, p) => {
    const rt = ctx.hub.get(p.id!);
    const body = (await req.json().catch(() => ({}))) as { wait?: boolean };
    rt.tx(() => rt.store.run("INSERT OR REPLACE INTO project_inputs (key, value_json) VALUES ('started', 'true')"));
    const run = ctx.driver.advance(rt).catch((e) => {
      rt.tx(() =>
        rt.emit({
          type: "supervisor.alert",
          payload: { detector: "lifecycle", severity: "critical", message: String(e) },
        }),
      );
      return rt.project.phase;
    });
    if (body.wait) return json({ phase: await run });
    return json({ started: true, phase: rt.project.phase }, 202);
  });
  ctx.extend?.(r);

  // Everything else in TA §26 is registered by later phases; until then it answers 501, not 404.
  for (const path of ["/projects/:id/graph/query"]) {
    r.get(path, () => notImplemented(path));
  }
  return r;
}

/** Memory, graph and dataset routes are traced in full (query in, exactly what came back) — TUI and worker calls. */
const TRACED = /^\/(?:internal\/)?projects\/([^/]+)\/(memory|graph|datasets)(\/|$)/;

async function tracedHandle(ctx: DaemonContext, router: HttpRouter, req: Request): Promise<Response | undefined> {
  const url = new URL(req.url);
  const m = TRACED.exec(url.pathname);
  if (!m || !ctx.hub.has(m[1]!)) return router.handle(req);
  const started = Date.now();
  const body =
    req.method === "GET"
      ? undefined
      : await req
          .clone()
          .text()
          .catch(() => undefined);
  const res = await router.handle(req);
  const text = res
    ? await res
        .clone()
        .text()
        .catch(() => "")
    : "";
  const parse = (t: string | undefined) => {
    if (t === undefined || t === "") return t;
    try {
      return JSON.parse(t) as unknown;
    } catch {
      return t;
    }
  };
  ctx.hub.get(m[1]!).tracer.write({
    ts: started,
    kind: "memory",
    name: `${req.method} ${url.pathname.replace(`/projects/${m[1]}`, "")}`,
    projectId: m[1]!,
    durationMs: Date.now() - started,
    ok: !!res && res.ok,
    input: { query: Object.fromEntries(url.searchParams), ...(body !== undefined ? { body: parse(body) } : {}) },
    output: { status: res?.status ?? 404, body: parse(text) },
  });
  return res;
}

export function serve(ctx: DaemonContext, port = 0) {
  const router = buildRouter(ctx);
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 0,
    async fetch(req) {
      const auth = req.headers.get("authorization") ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const path = new URL(req.url).pathname;
      if (path.startsWith("/internal/")) {
        if (!ctx.workerTokens.has(token)) return fail(401, "unauthorized", "bad worker token");
        return (await tracedHandle(ctx, router, req)) ?? fail(404, "not_found", path);
      }
      if (path.startsWith("/llm/")) {
        if (token !== ctx.token && !ctx.workerTokens.has(token)) return fail(401, "unauthorized", "bad token");
        return (await handleProxyRequest(ctx.llm, req)) ?? fail(404, "not_found", path);
      }
      if (token !== ctx.token) return fail(401, "unauthorized", "bad token");
      try {
        return (await tracedHandle(ctx, router, req)) ?? fail(404, "not_found", path);
      } catch (e) {
        return fail(500, "internal", e instanceof AppError ? e.message : String(e));
      }
    },
  });
}
