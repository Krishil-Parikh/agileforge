// Integration-mode bridge (plan P10-13): /internal/projects/:id/integration serves the worker's
// integration_continue tool. It runs on the calling agent's own recorded worktree (agents.worktree_path),
// never on a path the worker supplies. Owner: apps/daemon.
import { continueIntegration, formatConflictReport, isRebasing } from "@agileforge/gitops";
import type { ProjectHub } from "@agileforge/orchestrator";
import { NotFoundError } from "@agileforge/shared";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

export interface IntegrationApiDeps {
  hub: ProjectHub;
  who: (req: Request) => { projectId: string; agentId: string } | undefined;
}

export function integrationApiRoutes(r: HttpRouter, deps: IntegrationApiDeps): void {
  r.post("/internal/projects/:id/integration", async (req, p) => {
    const w = deps.who(req);
    if (!w || w.projectId !== p.id) throw new NotFoundError("worker token", p.id ?? "");
    const rt = deps.hub.get(p.id!);
    const wt = rt.repos.agents.get(w.agentId)?.worktree_path;
    if (!wt || !isRebasing(wt)) return json({ status: "not_integrating", report: "" });
    const s = continueIntegration(wt);
    if (s.status === "conflicts" || s.status === "unresolved")
      return json({ status: s.status, report: formatConflictReport(s.files) });
    rt.tx(() =>
      rt.emit({ type: "git.rebased", agentId: w.agentId, payload: { branch: "(integration)", onto: "integrated" } }),
    );
    return json({ status: "rebased", report: "" });
  });
}
