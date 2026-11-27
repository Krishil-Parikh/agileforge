// Live-run fix: `agileforge resume` cleared the paused flag but never re-drove the lifecycle, so bt-live sat at
// kickoff forever. The resume route must nudge the driver once the project is unpaused.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectHub } from "@agileforge/orchestrator";
import { durabilityRoutes } from "../src/durability.ts";
import { HttpRouter } from "../src/http.ts";

test("resume unpauses, then nudges the lifecycle with the unpaused project", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-resume-")));
  const rt = hub.create({
    name: "r",
    problemStatement: "a small api",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  const none = async () => undefined;
  const supervisor = { pauseAgents: none, resumeAgents: none, stopAgents: none } as never;
  const seen: boolean[] = [];
  const r = new HttpRouter();
  durabilityRoutes(r, { hub, supervisor, nudge: (p) => seen.push(!!p.project.paused) });
  const call = (path: string) => r.handle(new Request(`http://x${path}`, { method: "POST" }));

  await call(`/projects/${rt.id}/pause`);
  expect(seen).toEqual([]); // pausing never advances anything
  await call(`/projects/${rt.id}/resume`);
  expect(seen).toEqual([false]);
}, 30_000);
