// Team roster API (P8-19 support): proposal, edits replay, approve gate.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectHub } from "@agileforge/orchestrator";
import { HttpRouter } from "../src/http.ts";
import { type TeamDeps, teamRoutes } from "../src/index.ts";

function setup() {
  const home = mkdtempSync(join(tmpdir(), "af-team-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "t",
    problemStatement: "a react and postgres dashboard",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  let nudges = 0;
  const deps: TeamDeps = { getRt: (id) => hub.get(id), nudge: () => nudges++ };
  const r = new HttpRouter();
  teamRoutes(r, deps);
  const call = (method: string, path: string, body?: unknown) =>
    r.handle(new Request(`http://x${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
  return { rt, call, nudges: () => nudges };
}

async function data<T>(res: Response | undefined): Promise<T> {
  return ((await res!.json()) as { data: T }).data;
}

type Seat = { id: string; role: string; lane: string | null; modelProfile: string };
type TeamBody = { approved: boolean; roster: { seats: Seat[] } };

test("proposal serves score + roster; edits replay; approve unlocks kickoff nudge and locks edits", async () => {
  const { rt, call, nudges } = setup();
  let res = await call("GET", `/projects/${rt.id}/team`);
  let body = await data<TeamBody>(res);
  expect(body.approved).toBe(false);
  const devSeats = (b: TeamBody) => b.roster.seats.filter((s) => s.role === "developer").length;
  expect(devSeats(body)).toBeGreaterThanOrEqual(1);

  res = await call("POST", `/projects/${rt.id}/team`, { action: "add_developer" });
  body = await data<TeamBody>(res);
  expect(devSeats(body)).toBeGreaterThanOrEqual(2);
  const added = body.roster.seats[body.roster.seats.length - 1]!;
  expect(rt.repos.agents.get(added.id)).toBeTruthy(); // seats materialize as agent rows

  // Edits are stored as a replayable list, not applied destructively (idempotent on reload).
  res = await call("GET", `/projects/${rt.id}/team`);
  const again = await data<TeamBody>(res);
  expect(again.roster.seats.map((s) => s.id)).toEqual(body.roster.seats.map((s) => s.id));

  res = await call("POST", `/projects/${rt.id}/team`, {
    action: "set_seat",
    id: added.id,
    lane: "frontend",
    modelProfile: "cheap",
  });
  body = await data<TeamBody>(res);
  const seat = body.roster.seats.find((s) => s.lane === "frontend");
  expect(seat?.modelProfile).toBe("cheap");

  expect((await call("POST", `/projects/${rt.id}/team`, { action: "nope" }))!.status).toBe(404);
  expect((await call("POST", `/projects/${rt.id}/team`, { action: "set_seat", id: "ghost" }))!.status).toBe(404);

  res = await call("POST", `/projects/${rt.id}/team`, { action: "approve" });
  expect((await data<{ approved: boolean }>(res)).approved).toBe(true);
  expect(nudges()).toBe(1);
  const locked = await call("POST", `/projects/${rt.id}/team`, { action: "add_developer" });
  expect(locked!.status).toBe(409);
  res = await call("POST", `/projects/${rt.id}/team`, { action: "unapprove" });
  expect((await data<{ approved: boolean }>(res)).approved).toBe(false);
  expect((await call("POST", `/projects/${rt.id}/team`, { action: "approve" }))!.status).toBe(200);
});
