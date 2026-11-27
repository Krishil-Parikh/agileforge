// Read APIs for screens 14 (RTM + verifier) and 19 (Advisor & supervisor), plus "consult now" (plan P11-11/12
// support). The RTM is rebuilt from git on every read (TA §19.1: rebuildable from git alone). "Consult now" steers
// the agent to call ask_advisor with its current evidence — the consultation itself runs worker-side. Owner: apps/daemon.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractRequirements, getDoc } from "@agileforge/docs";
import { INTEGRATED, tryRevParse } from "@agileforge/gitops";
import { docsFs, type ProjectHub, readProjectInput, vaultDir } from "@agileforge/orchestrator";
import { buildRtm } from "@agileforge/qa";
import { NotFoundError } from "@agileforge/shared";
import { advisorUsage } from "./advisor-api.ts";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

export interface OversightDeps {
  hub: ProjectHub;
  budgets: (rt: import("@agileforge/orchestrator").ProjectRuntime) => {
    advisor_calls_per_sprint: number;
    per_sprint_usd: number;
  };
  steer: (projectId: string, agentId: string, text: string) => Promise<boolean>;
}

export function oversightRoutes(r: HttpRouter, deps: OversightDeps): void {
  r.get("/projects/:id/verification", (_q, p) => {
    const rt = deps.hub.get(p.id!);
    const repo = rt.project.repo_path;
    const sha = tryRevParse(repo, INTEGRATED);
    const reqIds = extractRequirements(getDoc(docsFs(rt), "PRD.md") ?? "").map((x) => x.id);
    const rtm = sha ? buildRtm({ repo, ref: sha, reqIds }) : [];
    let report: string | null = null;
    try {
      report = readFileSync(join(vaultDir(rt), "verification.md"), "utf8");
    } catch {}
    return json({
      integratedSha: sha,
      verification: readProjectInput(rt, "verification", null),
      report,
      rtm,
      reviewFlags: readProjectInput(rt, "review_flags", []),
    });
  });

  r.get("/projects/:id/oversight", (_q, p) => {
    const rt = deps.hub.get(p.id!);
    const calls = rt.store
      .all<{
        id: string;
        requester_agent_id: string;
        task_id: string | null;
        topic: string;
        advice_json: string | null;
        model: string;
        cost_usd: number;
        outcome: string | null;
        created_at: number;
      }>(
        "SELECT id, requester_agent_id, task_id, topic, advice_json, model, cost_usd, outcome, created_at FROM advisor_calls WHERE project_id=$p ORDER BY created_at DESC LIMIT 100",
        { p: rt.id },
      )
      .map((c) => ({
        id: c.id,
        agentId: c.requester_agent_id,
        taskId: c.task_id,
        topic: c.topic,
        advice: c.advice_json ? JSON.parse(c.advice_json) : null,
        model: c.model,
        costUsd: c.cost_usd,
        outcome: c.outcome,
        at: c.created_at,
      }));
    const alerts = rt.store
      .all<{ agent_id: string | null; task_id: string | null; payload_json: string; ts: number }>(
        "SELECT agent_id, task_id, payload_json, ts FROM events WHERE project_id=$p AND type='supervisor.alert' ORDER BY seq DESC LIMIT 100",
        { p: rt.id },
      )
      .map((a) => ({ agentId: a.agent_id, taskId: a.task_id, ...JSON.parse(a.payload_json), at: a.ts }));
    const b = deps.budgets(rt);
    return json({
      calls,
      usage: advisorUsage(rt),
      budget: { calls: b.advisor_calls_per_sprint, usd: b.per_sprint_usd },
      alerts,
    });
  });

  r.post("/projects/:id/agents/:aid/consult", async (req, p) => {
    const rt = deps.hub.get(p.id!);
    if (!rt.repos.agents.get(p.aid!)) throw new NotFoundError("agent", p.aid!);
    const body = (await req.json().catch(() => ({}))) as { topic?: string; question?: string };
    const topic = ["debugging", "architecture", "security", "performance"].includes(String(body.topic))
      ? String(body.topic)
      : "debugging";
    const ok = await deps.steer(
      rt.id,
      p.aid!,
      `[SME] Consult the advisor now: call ask_advisor (topic ${topic}) with your current error output and the files you are working on${body.question ? ` — question: ${body.question}` : ""}.`,
    );
    return json({ requested: ok });
  });
}
