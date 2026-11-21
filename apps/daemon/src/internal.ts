// Worker-facing routes (per-worker bearer tokens) and the task/agent control routes that drive them.
import type { EventInput, EventType } from "@agileforge/events";
import { type ProjectHub, parseTaskCard, runSingleTask, setStage, TaskCardSchema } from "@agileforge/orchestrator";
import { newId } from "@agileforge/shared";
import type { ToolExecState } from "@agileforge/store";
import { parse as parseYaml } from "yaml";
import { fail, type HttpRouter, json } from "./http.ts";
import type { WorkerSupervisor } from "./workers.ts";

/** Wire shape of a worker ledger record (mirrors @agileforge/harness LedgerRecord; daemon may not import harness). */
interface LedgerRecord {
  callId: string;
  tool: string;
  args: unknown;
  state: string;
  ts: number;
  taskId?: string;
  resultSummary?: string;
  diff?: string;
}

export interface Who {
  projectId: string;
  agentId: string;
}

/** Approvals a worker is blocked on, resolved by POST /projects/:id/approvals/:apid. */
const waiters = new Map<string, (status: string) => void>();

export function resolveApprovalWaiter(id: string, status: string): void {
  waiters.get(id)?.(status);
  waiters.delete(id);
}

export function internalRoutes(
  r: HttpRouter,
  ctx: { hub: ProjectHub; supervisor: WorkerSupervisor; who: (req: Request) => Who | undefined },
) {
  const guard = (req: Request, projectId?: string): Who | Response => {
    const w = ctx.who(req);
    if (!w) return fail(401, "unauthorized", "unknown worker token");
    if (projectId && w.projectId !== projectId) return fail(403, "forbidden", "token is for another project");
    return w;
  };

  r.post("/internal/workers/register", async (req) => {
    const w = guard(req);
    if (w instanceof Response) return w;
    const { url } = (await req.json()) as { url: string };
    const rt = ctx.hub.get(w.projectId);
    rt.tx(() => {
      if (rt.repos.agents.get(w.agentId)) rt.repos.agents.update(w.agentId, { a2a_endpoint: url });
    });
    ctx.supervisor.registered(w.projectId, w.agentId, url);
    return json({ ok: true });
  });

  r.post("/internal/workers/control", async (req) => {
    const w = guard(req);
    if (w instanceof Response) return w;
    const { url } = (await req.json()) as { url: string };
    ctx.supervisor.controlRegistered(w.projectId, w.agentId, url);
    return json({ ok: true });
  });

  r.post("/internal/projects/:id/events", async (req, p) => {
    const w = guard(req, p.id);
    if (w instanceof Response) return w;
    const { events } = (await req.json()) as { events: EventInput<EventType>[] };
    const rt = ctx.hub.get(p.id!);
    rt.tx(() => {
      for (const ev of events) rt.emit({ ...ev, agentId: w.agentId });
    });
    return json({ accepted: events.length });
  });

  r.post("/internal/projects/:id/tool-executions", async (req, p) => {
    const w = guard(req, p.id);
    if (w instanceof Response) return w;
    const { record } = (await req.json()) as { record: LedgerRecord };
    const rt = ctx.hub.get(p.id!);
    rt.tx(() => {
      const existing = rt.repos.toolExecutions.get(record.callId);
      const row = {
        state: record.state as ToolExecState,
        result_summary: record.resultSummary ?? null,
        diff: record.diff ?? null,
        finished_at: record.state === "IN_FLIGHT" ? null : record.ts,
      };
      if (existing) rt.repos.toolExecutions.update(record.callId, row);
      else
        rt.repos.toolExecutions.insert({
          call_id: record.callId,
          project_id: p.id!,
          agent_id: w.agentId,
          task_id: record.taskId && rt.repos.tasks.get(record.taskId) ? record.taskId : null,
          tool: record.tool,
          args_json: JSON.stringify(record.args ?? {}),
          started_at: record.ts,
          ...row,
        });
    });
    return json({ ok: true });
  });

  r.post("/internal/projects/:id/approvals/wait", async (req, p) => {
    const w = guard(req, p.id);
    if (w instanceof Response) return w;
    const { kind, title, payload } = (await req.json()) as {
      kind: string;
      title: string;
      payload: Record<string, unknown>;
    };
    const rt = ctx.hub.get(p.id!);
    const id = newId("apr");
    rt.tx(() => {
      rt.repos.approvals.insert({
        id,
        project_id: p.id!,
        agent_id: w.agentId,
        kind,
        title,
        payload_json: JSON.stringify(payload),
        status: "pending",
        response_json: null,
        created_at: Date.now(),
        resolved_at: null,
      });
      rt.emit({
        type: "approval.requested",
        agentId: w.agentId,
        payload: { approvalId: id, kind, title, blocking: false },
      });
      if (rt.repos.agents.get(w.agentId)) rt.repos.agents.update(w.agentId, { status: "waiting_input" });
    });
    const status = await new Promise<string>((resolve) => {
      waiters.set(id, resolve);
      req.signal.addEventListener("abort", () => resolve("rejected"));
    });
    rt.tx(() => rt.repos.agents.get(w.agentId) && rt.repos.agents.update(w.agentId, { status: "working" }));
    return json({ id, status });
  });

  // ---- public control routes that use workers ----
  r.post("/projects/:id/tasks/run", async (req, p) => {
    const rt = ctx.hub.get(p.id!);
    const body = (await req.json()) as { card?: unknown; yaml?: string; agentId?: string; wait?: boolean };
    const card = body.yaml
      ? parseTaskCard(body.yaml)
      : TaskCardSchema.parse(typeof body.card === "string" ? parseYaml(body.card) : body.card);
    const run = runSingleTask(rt, card, ctx.supervisor, body.agentId ? { agentId: body.agentId } : {});
    if (body.wait) return json(await run);
    run.catch((e) => {
      rt.tx(() =>
        rt.emit({
          type: "supervisor.alert",
          taskId: card.id,
          payload: { detector: "task_runner", severity: "critical", message: String(e) },
        }),
      );
      // Never leave a task stuck in `working` when its runner died.
      if (rt.repos.tasks.get(card.id))
        setStage(rt, card.id, "blocked", `task runner failed: ${String(e).slice(0, 200)}`);
    });
    return json({ taskId: card.id, started: true }, 202);
  });

  r.post("/projects/:id/agents/:aid/message", async (req, p) => {
    const { text, followUp } = (await req.json()) as { text: string; followUp?: boolean };
    const rt = ctx.hub.get(p.id!);
    const ok = await ctx.supervisor.steer(p.id!, p.aid!, text, !!followUp);
    rt.tx(() =>
      rt.emit({
        type: "agent.message",
        agentId: p.aid!,
        payload: { from: "you", to: p.aid!, body: text, kind: followUp ? "follow_up" : "steering" },
      }),
    );
    return ok ? json({ delivered: true }) : fail(409, "conflict", `agent ${p.aid} has no running worker`);
  });

  r.post("/projects/:id/approvals/:apid", async (req, p) => {
    const { decision, response } = (await req.json()) as {
      decision: "approved" | "rejected" | "answered" | "skipped";
      response?: unknown;
    };
    const rt = ctx.hub.get(p.id!);
    const a = rt.repos.approvals.require(p.apid!);
    if (a.status !== "pending") return fail(409, "conflict", `approval already ${a.status}`);
    rt.tx(() => {
      rt.repos.approvals.update(p.apid!, {
        status: decision,
        response_json: response ? JSON.stringify(response) : null,
        resolved_at: Date.now(),
      });
      rt.emit({ type: "approval.resolved", agentId: a.agent_id, payload: { approvalId: a.id, status: decision } });
    });
    resolveApprovalWaiter(a.id, decision);
    return json({ ok: true });
  });

  r.get("/projects/:id/approvals", (_q, p, url) => {
    const rt = ctx.hub.get(p.id!);
    const status = url.searchParams.get("status");
    return json(
      status
        ? rt.repos.approvals.where({ project_id: p.id!, status: status as never }, "created_at")
        : rt.repos.approvals.where({ project_id: p.id! }, "created_at DESC"),
    );
  });

  r.get("/projects/:id/tasks", (_q, p) => json(ctx.hub.get(p.id!).repos.tasks.where({ project_id: p.id! }, "id")));
  r.get("/projects/:id/tasks/:tid", (_q, p) => json(ctx.hub.get(p.id!).repos.tasks.require(p.tid!)));
}
