// Worker-facing routes (per-worker bearer tokens) and the task/agent/approval control routes that drive them.
import type { EventInput, EventType } from "@agileforge/events";
import {
  addDegradedMode,
  approvalView,
  type ProjectHub,
  parseTaskCard,
  requestApproval,
  resolveApproval,
  runPreflight,
  runSingleTask,
  setStage,
  TaskCardSchema,
  waitForApproval,
} from "@agileforge/orchestrator";
import { APPROVAL_KINDS, type ApprovalKind } from "@agileforge/policy";
import type { ApprovalStatus, ToolExecState } from "@agileforge/store";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { answerBudgetAlarm } from "./budget-answer.ts";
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

interface SandboxReport {
  kind: "srt" | "docker" | "none";
  degraded: boolean;
  skipped: Array<{ kind: string; reason: string; needsInstall?: boolean }>;
}

export interface Who {
  projectId: string;
  agentId: string;
}

export const Resolve = z.object({
  decision: z.enum(["approved", "rejected", "answered", "skipped"]),
  // nullable: the CLI's `approve <id>` sends `response: null` when no text follows (live run: 400 on every approve)
  response: z.record(z.string(), z.unknown()).nullable().optional(),
});

export function internalRoutes(
  r: HttpRouter,
  ctx: {
    hub: ProjectHub;
    supervisor: WorkerSupervisor;
    who: (req: Request) => Who | undefined;
    nudge?: (rt: import("@agileforge/orchestrator").ProjectRuntime) => void;
  },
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
    const { url, sandbox } = (await req.json()) as { url: string; sandbox?: SandboxReport };
    const rt = ctx.hub.get(w.projectId);
    rt.tx(() => {
      if (rt.repos.agents.get(w.agentId)) rt.repos.agents.update(w.agentId, { a2a_endpoint: url });
    });
    if (sandbox?.degraded) {
      // No OS sandbox: record the degraded mode (shown red) and offer the fix as an approval (TA §21.2, §22.1).
      addDegradedMode(rt, "no_sandbox", sandbox.skipped.map((s) => `${s.kind}: ${s.reason}`).join("; "));
      // An SME "skip" is remembered: dedupeKey only covers pending cards, so the card used to come back on every
      // worker registration (live run: once per daemon restart).
      const skippedBefore = rt.repos.approvals
        .where({ project_id: rt.id, kind: "env_install", status: "skipped" })
        .some((a) => (JSON.parse(a.payload_json) as { dedupeKey?: string }).dedupeKey === "env:srt-windows");
      if (!skippedBefore && sandbox.skipped.some((s) => s.kind === "srt" && s.needsInstall)) {
        requestApproval(rt, {
          kind: "env_install",
          title: "Set up the Windows sandbox (srt-win)?",
          dedupeKey: "env:srt-windows",
          payload: {
            why: "Agents currently run commands with no OS sandbox. sandbox-runtime's Windows backend needs a one-time elevated install.",
            command: "npx @anthropic-ai/sandbox-runtime windows-install",
            impact: "Creates the srt-sandbox local account and a WFP egress filter (one UAC prompt).",
            reversible: true,
            undo: "npx @anthropic-ai/sandbox-runtime windows-uninstall",
            tool: "srt-windows",
            options: [
              { id: "install", label: "Install" },
              { id: "manual", label: "I'll do it myself" },
              { id: "skip", label: "Skip (stay on no_sandbox)" },
            ],
          },
        });
      }
    }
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
      for (const ev of events) {
        rt.emit({ ...ev, agentId: w.agentId });
        // Mode is part of the agent row (TA §23) so views and restarts see it without replaying events.
        if (ev.type === "agent.mode_changed" && rt.repos.agents.get(w.agentId))
          rt.repos.agents.update(w.agentId, { mode: (ev.payload as { to: string }).to });
      }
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
    const body = (await req.json()) as { kind: string; title: string; payload: Record<string, unknown> };
    const kind = (APPROVAL_KINDS as readonly string[]).includes(body.kind)
      ? (body.kind as ApprovalKind)
      : "custom_guidance";
    const rt = ctx.hub.get(p.id!);
    const a = requestApproval(rt, { kind, title: body.title, payload: body.payload, agentId: w.agentId });
    rt.tx(() => rt.repos.agents.get(w.agentId) && rt.repos.agents.update(w.agentId, { status: "waiting_input" }));
    const d = await waitForApproval(rt, a.id, req.signal);
    rt.tx(() => rt.repos.agents.get(w.agentId) && rt.repos.agents.update(w.agentId, { status: "working" }));
    return json({ id: a.id, status: d.status, response: d.response });
  });

  // ---- public control routes ----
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

  r.post("/projects/:id/preflight", async (req, p) => {
    const rt = ctx.hub.get(p.id!);
    const body = (await req.json().catch(() => ({}))) as { auto?: "skip" | "install"; wait?: boolean };
    const run = runPreflight(rt, body.auto ? { auto: body.auto } : {});
    if (body.wait) return json(await run);
    run.catch((e) =>
      rt.tx(() =>
        rt.emit({ type: "supervisor.alert", payload: { detector: "preflight", severity: "warn", message: String(e) } }),
      ),
    );
    return json({ started: true }, 202);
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
    const body = Resolve.parse(await req.json());
    const rt = ctx.hub.get(p.id!);
    const row = resolveApproval(rt, p.apid!, {
      status: body.decision as Exclude<ApprovalStatus, "pending">,
      response: body.response ?? null,
    });
    await answerBudgetAlarm(ctx.supervisor, row);
    // Approvals drive lifecycle waits (sprint_plan, debate_deadlock, sme_doc_review): re-enter the driver.
    ctx.nudge?.(rt);
    return json(approvalView(row));
  });

  r.get("/projects/:id/approvals", (_q, p, url) => {
    const rt = ctx.hub.get(p.id!);
    const status = url.searchParams.get("status");
    const rows = status
      ? rt.repos.approvals.where({ project_id: p.id!, status: status as ApprovalStatus }, "created_at")
      : rt.repos.approvals.where({ project_id: p.id! }, "status = 'pending' DESC, created_at DESC");
    return json(rows.map(approvalView));
  });

  r.get("/projects/:id/tasks", (_q, p) => json(ctx.hub.get(p.id!).repos.tasks.where({ project_id: p.id! }, "id")));
  r.get("/projects/:id/tasks/:tid", (_q, p) => json(ctx.hub.get(p.id!).repos.tasks.require(p.tid!)));
}
