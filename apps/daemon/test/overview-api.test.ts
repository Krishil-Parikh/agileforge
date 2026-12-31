// The web control plane's overview: started flag, wizard input, sprint progress, and the skill catalogue.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectHub, writeProjectInput } from "@agileforge/orchestrator";
import { HttpRouter } from "../src/http.ts";
import { overviewRoutes } from "../src/overview-api.ts";

test("overview: started, wizard, sprints with progress; skills list and body", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-overview-")));
  const rt = hub.create({
    name: "o",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  const r = new HttpRouter();
  overviewRoutes(r, { hub });
  const get = async <T>(path: string) =>
    ((await (await r.handle(new Request(`http://x${path}`)))!.json()) as { data: T }).data;
  type O = { started: boolean; wizard: unknown; sprints: { number: number; tasks: number; done: number }[] };
  const before = await get<O>(`/projects/${rt.id}/overview`);
  expect(before.started).toBe(false);
  expect(before.sprints).toEqual([]);

  writeProjectInput(rt, "started", true);
  writeProjectInput(rt, "wizard", { constraints: "python only" });
  rt.tx(() => {
    rt.repos.sprints.insert({
      id: "spr-01",
      project_id: rt.id,
      number: 1,
      goal: "g",
      status: "active",
      base_integrated_sha: "",
      final_integrated_sha: null,
      started_at: 1,
      completed_at: null,
    });
    for (const [id, stage] of [
      ["T-1", "done"],
      ["T-2", "working"],
      ["T-3", "canceled"],
    ] as const)
      rt.repos.tasks.insert({
        id,
        project_id: rt.id,
        sprint_id: "spr-01",
        title: id,
        spec_yaml: "",
        lane: null,
        stage,
        assigned_agent_id: null,
        branch: null,
        merge_sha: null,
        attempts: 0,
        created_at: 1,
        updated_at: 1,
      });
  });
  const after = await get<O>(`/projects/${rt.id}/overview`);
  expect(after.started).toBe(true);
  expect(after.wizard).toEqual({ constraints: "python only" });
  expect(after.sprints[0]).toMatchObject({ number: 1, tasks: 2, done: 1 });

  const skills = await get<{ name: string }[]>("/skills");
  expect(skills.length).toBeGreaterThan(0);
  const one = await get<{ body: string }>(`/skills/${skills[0]!.name}`);
  expect(one.body.length).toBeGreaterThan(0);
});
