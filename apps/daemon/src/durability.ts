// Pause / resume / checkpoints / restart-as-fork / per-agent control routes (TA §24, §26).
import {
  agentView,
  forkFromCheckpoint,
  type ProjectHub,
  pauseProject,
  previewRestart,
  resumeProject,
  takeCheckpoint,
} from "@agileforge/orchestrator";
import { z } from "zod";
import { fail, type HttpRouter, json } from "./http.ts";
import type { WorkerSupervisor } from "./workers.ts";

const Restart = z.object({ checkpointId: z.string(), confirm: z.string().optional() });

export function durabilityRoutes(
  r: HttpRouter,
  ctx: {
    hub: ProjectHub;
    supervisor: WorkerSupervisor;
    /** Re-drive the lifecycle after a resume (no-op for projects never started). */
    nudge?: (rt: ReturnType<ProjectHub["get"]>) => void;
  },
) {
  r.post("/projects/:id/pause", async (req, p) => {
    const body = (await req.json().catch(() => ({}))) as { reason?: string };
    await pauseProject(ctx.hub.get(p.id!), ctx.supervisor, body.reason);
    return json({ paused: true });
  });

  r.post("/projects/:id/resume", async (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    await resumeProject(rt, ctx.supervisor);
    ctx.nudge?.(rt);
    return json({ paused: false });
  });

  r.get("/projects/:id/checkpoints", (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    return json(rt.repos.checkpointsFor(p.id!));
  });

  r.post("/projects/:id/checkpoints", async (req, p) => {
    const body = (await req.json().catch(() => ({}))) as { label?: string };
    const row = await takeCheckpoint(ctx.hub.get(p.id!), "manual", body.label?.slice(0, 120) || "Manual checkpoint");
    return json(row, 201);
  });

  r.get("/projects/:id/restart/preview", (_q, p, url) => {
    const id = url.searchParams.get("checkpointId");
    if (!id) return fail(400, "bad_request", "checkpointId is required");
    return json(previewRestart(ctx.hub.get(p.id!), id));
  });

  // Restart = fork (TA §24.3): pause, stop workers, restore code/memory/DB/cursors, new timeline, re-run preflight.
  r.post("/projects/:id/restart", async (req, p) => {
    const body = Restart.parse(await req.json());
    const rt = ctx.hub.get(p.id!);
    const ck = rt.repos.checkpoints.require(body.checkpointId);
    // design §7.2: the human types the label's first word to confirm.
    const word = ck.label.split(/\s+/)[0] ?? "";
    if (body.confirm !== undefined && body.confirm.trim().toLowerCase() !== word.toLowerCase()) {
      return fail(400, "bad_request", `type "${word}" to confirm the restart`);
    }
    await pauseProject(rt, ctx.supervisor, `restarting from "${ck.label}"`);
    await ctx.supervisor.stopAgents(rt.id);
    const fresh = await forkFromCheckpoint(ctx.hub, rt, ck.id);
    return json({ timelineId: fresh.project.timeline_id, phase: fresh.project.phase, paused: true });
  });

  r.get("/projects/:id/agents/:aid", (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    const a = rt.repos.agents.require(p.aid!);
    const execs = rt.store.all<{ tool: string; state: string; started_at: number }>(
      "SELECT tool, state, started_at FROM tool_executions WHERE agent_id=$a ORDER BY started_at DESC LIMIT 50",
      { a: a.id },
    );
    const leases = rt.store.all("SELECT * FROM leases WHERE agent_id=$a AND released_at IS NULL", { a: a.id });
    return json({ ...agentView(a), recentTools: execs, leases });
  });

  for (const action of ["pause", "resume", "restart"] as const) {
    r.post(`/projects/:id/agents/:aid/${action}`, async (_q, p) => {
      const rt = ctx.hub.get(p.id!);
      rt.repos.agents.require(p.aid!);
      if (action !== "restart") {
        // The worker reports its own change of state; all that is left to say is when there is no worker to ask.
        const done = await (action === "pause"
          ? ctx.supervisor.pauseAgent(p.id!, p.aid!)
          : ctx.supervisor.resumeAgent(p.id!, p.aid!));
        return done
          ? json({ ok: true })
          : fail(409, "conflict", `${p.aid} is not running, so there is nothing to ${action}`);
      }
      await ctx.supervisor.restartAgent(p.id!, p.aid!);
      rt.tx(() => rt.emit({ type: "agent.status_changed", agentId: p.aid!, payload: { from: "?", to: "stopped" } }));
      return json({ ok: true });
    });
  }
}
