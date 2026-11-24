// Team roster API (plan P8-19 support; DESIGN §6.5): the TUI reads the proposal (score bars, seats, coupling
// note) and applies +/−/e edits and the approve action here. Approving nudges the lifecycle so the waiting
// team_forming runner continues into the kickoff. Owner: apps/daemon.
import {
  applyEdits,
  proposeTeam,
  readProjectInput,
  syncSeats,
  type TeamEdit,
  type TeamProposal,
  writeProjectInput,
} from "@agileforge/orchestrator";
import { ConflictError, NotFoundError } from "@agileforge/shared";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

export interface TeamDeps {
  getRt: (id: string) => import("@agileforge/orchestrator").ProjectRuntime;
  /** Wire to driver.advance so approval continues the lifecycle. */
  nudge: (rt: import("@agileforge/orchestrator").ProjectRuntime) => void;
}

export function teamRoutes(r: HttpRouter, deps: TeamDeps): void {
  r.get("/projects/:id/team", async (_req, p) => {
    const rt = deps.getRt(p.id!);
    const proposal = await proposeTeam(rt);
    return json({ ...proposal, roster: applyEdits(proposal.roster, proposal.edits) });
  });

  r.post("/projects/:id/team", async (req, p) => {
    const rt = deps.getRt(p.id!);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "");
    const proposal = await proposeTeam(rt);
    if (action === "approve") {
      if (proposal.approved) return json({ approved: true, already: true });
      writeProjectInput(rt, "team_proposal", { ...proposal, approved: true });
      deps.nudge(rt);
      return json({ approved: true });
    }
    if (action === "unapprove") {
      if (!proposal.approved) throw new ConflictError("roster not approved");
      writeProjectInput(rt, "team_proposal", { ...proposal, approved: false });
      return json({ approved: false });
    }
    if (proposal.approved) throw new ConflictError("approved roster is locked; unapprove first");
    let edit: TeamEdit | null = null;
    if (action === "add_developer") edit = { action };
    else if (action === "remove_developer") edit = { action };
    else if (action === "set_seat")
      edit = {
        action,
        id: String(body.id ?? ""),
        ...(body.lane !== undefined ? { lane: String(body.lane) } : {}),
        ...(body.skills !== undefined ? { skills: (body.skills as unknown[]).map(String) } : {}),
        ...(body.modelProfile !== undefined ? { modelProfile: String(body.modelProfile) } : {}),
      };
    if (!edit) throw new NotFoundError("team action", action);
    const applied = applyEdits(proposal.roster, proposal.edits);
    if (edit.action === "set_seat" && !applied.seats.some((s) => s.id === edit!.id))
      throw new NotFoundError("seat", String(edit.id));
    const edits = [...proposal.edits, edit];
    // The stored roster stays the base proposal; edits are replayed deterministically on every read.
    syncSeats(rt, applyEdits(applied, [edit]));
    writeProjectInput(rt, "team_proposal", { ...proposal, edits });
    return json({ edits, roster: applyEdits(applied, [edit]) });
  });
}
