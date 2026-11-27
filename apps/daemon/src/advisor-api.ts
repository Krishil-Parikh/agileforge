// Advisor bridge (plan P11-05/06; TA §20.1): /internal/projects/:id/advisor serves the worker's ask_advisor tool.
// `admit` enforces the per-sprint budget (llm budgets.advisor_calls_per_sprint and per_sprint_usd for advisor spend)
// and refuses a repeat of an evidence fingerprint that was already answered; `record` writes advisor_calls.
// The consultation itself runs worker-side (packages/agents consultAdvisor) through the proxied LLM. Owner: apps/daemon.
import type { ProjectHub, ProjectRuntime } from "@agileforge/orchestrator";
import { NotFoundError, newId } from "@agileforge/shared";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

export interface AdvisorApiDeps {
  hub: ProjectHub;
  who: (req: Request) => { projectId: string; agentId: string } | undefined;
  budgets: (rt: ProjectRuntime) => { advisor_calls_per_sprint: number; per_sprint_usd: number };
}

/** Start of the current sprint (calls before it belong to an earlier budget window); 0 without a sprint. */
function sprintStart(rt: ProjectRuntime): number {
  const s = rt.store.get<{ started_at: number | null }>(
    "SELECT started_at FROM sprints WHERE project_id=$p AND status != 'completed' ORDER BY number DESC LIMIT 1",
    { p: rt.id },
  );
  return s?.started_at ?? 0;
}

export function advisorUsage(rt: ProjectRuntime): { calls: number; usd: number; since: number } {
  const since = sprintStart(rt);
  const r = rt.store.get<{ n: number; usd: number | null }>(
    "SELECT COUNT(*) AS n, SUM(cost_usd) AS usd FROM advisor_calls WHERE project_id=$p AND created_at >= $s",
    { p: rt.id, s: since },
  )!;
  return { calls: r.n, usd: r.usd ?? 0, since };
}

export function advisorRoutes(r: HttpRouter, deps: AdvisorApiDeps): void {
  r.post("/internal/projects/:id/advisor", async (req, p) => {
    const w = deps.who(req);
    if (!w || w.projectId !== p.id) throw new NotFoundError("worker token", p.id ?? "");
    const rt = deps.hub.get(p.id!);
    const body = (await req.json()) as {
      action: "admit" | "record";
      topic: string;
      fingerprint: string;
      taskId?: string;
      advice?: unknown;
      model?: string;
      costUsd?: number;
    };
    if (body.action === "admit") {
      const seen = rt.store.get<{ id: string; created_at: number }>(
        "SELECT id, created_at FROM advisor_calls WHERE project_id=$p AND evidence_ref=$f LIMIT 1",
        { p: rt.id, f: body.fingerprint },
      );
      if (seen)
        return json({
          ok: false,
          reason: `already answered for this evidence (${seen.id}); attach new evidence — a new error, test result or diff`,
        });
      const b = deps.budgets(rt);
      const u = advisorUsage(rt);
      if (u.calls >= b.advisor_calls_per_sprint)
        return json({
          ok: false,
          reason: `advisor budget spent: ${u.calls}/${b.advisor_calls_per_sprint} calls this sprint`,
        });
      if (u.usd >= b.per_sprint_usd)
        return json({ ok: false, reason: `advisor spend cap reached: $${u.usd.toFixed(2)} this sprint` });
      return json({ ok: true });
    }
    const id = newId("adv");
    const taskId = body.taskId && rt.repos.tasks.get(body.taskId) ? body.taskId : null;
    rt.tx(() => {
      rt.store.run(
        `INSERT INTO advisor_calls (id, project_id, requester_agent_id, task_id, topic, evidence_ref, advice_json, model, cost_usd, created_at)
         VALUES ($id, $p, $a, $t, $topic, $f, $adv, $m, $c, $now)`,
        {
          id,
          p: rt.id,
          a: w.agentId,
          t: taskId,
          topic: body.topic,
          f: body.fingerprint,
          adv: JSON.stringify(body.advice ?? null),
          m: body.model ?? "?",
          c: body.costUsd ?? 0,
          now: Date.now(),
        },
      );
      rt.emit({
        type: "agent.message",
        agentId: w.agentId,
        ...(taskId ? { taskId } : {}),
        payload: { from: "advisor", to: w.agentId, kind: "advice", body: `advisor (${body.topic}) answered ${id}` },
      });
    });
    return json({ id });
  });
}
