// Sprint runner chain (P9-12): planning → approval → active → review → retro, on a stub LLM.
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putDoc } from "@agileforge/docs";
import type { LLMClient } from "@agileforge/llm";
import {
  docsFs,
  ensureRepo,
  ProjectHub,
  resolveApproval,
  retroRunner,
  sprintActiveRunner,
  sprintPlanningRunner,
  sprintReviewRunner,
  writeProjectInput,
} from "../src/index.ts";

const BACKLOG = {
  epics: [
    {
      id: "E-1",
      title: "Orders",
      stories: [
        {
          id: "S-1",
          title: "core",
          req_ids: ["REQ-001"],
          tasks: [
            {
              id: "T-001",
              title: "schema",
              req_ids: ["REQ-001"],
              lane: "backend",
              depends_on: [],
              contracts: [],
              allowed_paths: ["api/db/**"],
              acceptance: ["migration applies"],
              estimate: "S",
            },
            {
              id: "T-002",
              title: "create order api",
              req_ids: ["REQ-001"],
              lane: "backend",
              depends_on: ["T-001"],
              contracts: [],
              allowed_paths: ["api/orders/**"],
              acceptance: ["POST /orders 201"],
              estimate: "M",
            },
          ],
        },
      ],
    },
  ],
};
const PRD = "# PRD\n## Requirements\n### REQ-001: Place order\nAcceptance criteria:\n- POST /orders returns 201";

function llm(): LLMClient {
  return {
    async structured(req: { attribution: { purpose: string } }) {
      if (req.attribution.purpose.startsWith("backlog")) return { value: BACKLOG };
      if (req.attribution.purpose === "review") return { value: { verdict: "accept", notes: [] } };
      if (req.attribution.purpose === "retro")
        return { value: { wentWell: ["flow"], wentBadly: ["flaky"], agreements: ["rebase before merge"] } };
      if (req.attribution.purpose === "standup")
        return { value: { done: ["T-001"], doing: ["T-002"], blockers: [], no_update: false } };
      return { value: {} };
    },
    async complete() {
      return {
        message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
        usage: { input: 1, output: 1 },
        model: { provider: "fake", model: "stub" },
      };
    },
  } as unknown as LLMClient;
}

const host = { ensureWorker: async () => ({ url: "http://127.0.0.1:1", token: "t" }) } as never;

function setup() {
  const home = mkdtempSync(join(tmpdir(), "af-sp-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "sp",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureRepo(rt);
  putDoc(docsFs(rt), "PRD.md", PRD);
  writeProjectInput(rt, "team_proposal", {
    complexity: { score: 4, parts: {}, signals: {} },
    roster: {
      score: 4,
      developers: 2,
      maxParallel: 1,
      couplingNote: null,
      lanes: { backend: ["ts"] },
      seats: [
        {
          id: "sm-01",
          role: "scrum_master",
          profile: "cheap",
          displayName: "SM",
          modelProfile: "cheap",
          lane: null,
          skills: [],
        },
        {
          id: "dev-fs-01",
          role: "developer",
          profile: "dev",
          displayName: "Dev",
          modelProfile: "dev",
          lane: "backend",
          skills: [],
        },
      ],
    },
    approved: true,
    edits: [],
  });
  return rt;
}

const sig = () => new AbortController().signal;
const sprintRow = (rt: ReturnType<typeof setup>, n: number) =>
  rt.store.get<{ id: string; status: string; started_at: number | null }>(
    "SELECT id, status, started_at FROM sprints WHERE project_id=$p AND number=$n",
    { p: rt.id, n },
  );

test("planning proposes, blocks on approval, then materializes the sprint", async () => {
  const rt = setup();
  const run = sprintPlanningRunner({ llm: llm(), host });
  const out = await run.run({ rt, signal: sig() });
  expect(out.next).toBeUndefined();
  expect(out.detail).toContain("awaiting sprint_plan approval");
  const ap = rt.repos.approvals.where({ project_id: rt.id, kind: "sprint_plan" })[0];
  expect(ap).toBeTruthy();
  // Still pending → stays.
  expect((await run.run({ rt, signal: sig() })).next).toBeUndefined();
  // Approve → materialize sprint-01, its two tasks and plan.md, advance to sprint_active.
  resolveApproval(rt, ap!.id, { status: "approved", response: {} });
  const done = await run.run({ rt, signal: sig() });
  expect(done.next).toBe("sprint_active");
  expect(sprintRow(rt, 1)?.status).toBe("planned");
  const tasks = rt.repos.tasks.where({ project_id: rt.id });
  expect(tasks.map((t) => t.id).sort()).toEqual(["T-001", "T-002"]);
  expect(readdirSync(join(rt.project.repo_path, ".team-memory", "sprints", "sprint-01"))).toContain("plan.md");
}, 60_000);

test("active dispatches the ready task, completes when done, review + retro close the sprint", async () => {
  const rt = setup();
  // Pre-materialize an approved sprint with one ready task.
  writeProjectInput(rt, "backlog", BACKLOG);
  writeProjectInput(rt, "sprint_plan", {
    sprint: 1,
    goal: "orders",
    taskIds: ["T-001", "T-002"],
    points: 5,
    capacity: 8,
    notes: [],
  });
  rt.tx(() => {
    rt.repos.sprints.insert({
      id: "spr-01",
      project_id: rt.id,
      number: 1,
      goal: "orders",
      status: "planned",
      base_integrated_sha: "",
      final_integrated_sha: null,
      started_at: null,
      completed_at: Date.now(),
    });
    for (const t of BACKLOG.epics[0]!.stories[0]!.tasks)
      rt.repos.tasks.insert({
        id: t.id,
        project_id: rt.id,
        sprint_id: "spr-01",
        title: t.title,
        spec_yaml: `id: ${t.id}\ntitle: ${t.title}\nreq_ids: [REQ-001]\nlane: ${t.lane}\ndepends_on: [${t.depends_on.map((d) => `"${d}"`).join(", ")}]\nallowed_paths: ["${t.allowed_paths[0]}"]\nacceptance: ["x"]\nestimate: M\n`,
        lane: t.lane,
        stage: "working_queued",
        assigned_agent_id: null,
        branch: null,
        merge_sha: null,
        attempts: 0,
        created_at: Date.now(),
        updated_at: Date.now(),
      });
  });
  const active = sprintActiveRunner({ llm: llm(), host, sprintDays: 3 });
  const first = await active.run({ rt, signal: sig() });
  expect(first.detail).toMatch(/dispatched/);
  // Mark tasks done → next advance moves to review.
  rt.tx(() => {
    for (const id of ["T-001", "T-002"]) rt.repos.tasks.update(id, { stage: "done" });
    for (const t of rt.repos.tasks.where({ project_id: rt.id }).filter((x) => x.lane === "qa"))
      rt.repos.tasks.update(t.id, { stage: "done" });
  });
  const second = await active.run({ rt, signal: sig() });
  expect(second.next).toBe("sprint_review");
  const review = await sprintReviewRunner({ llm: llm(), host }).run({ rt, signal: sig() });
  expect(review.next).toBe("retro");
  expect(readdirSync(join(rt.project.repo_path, ".team-memory", "sprints", "sprint-01"))).toContain("review.md");
  const retro = await retroRunner({ llm: llm(), host }).run({ rt, signal: sig() });
  // backlog fully done → verifying; agreements recorded.
  expect(retro.next).toBe("verifying");
  const said = rt.store.all<{ type: string }>("SELECT type FROM events WHERE type LIKE 'meeting.%' ORDER BY seq");
  expect(said.map((e) => e.type)).toEqual(expect.arrayContaining(["meeting.started", "meeting.turn", "meeting.ended"]));
  expect((await import("../src/index.ts")).readProjectInput(rt, "team_agreements", "")).toContain(
    "rebase before merge",
  );
}, 120_000);

test("seatFor: lane match first, never a busy developer, null when all are busy (P10-15)", async () => {
  const { seatFor } = await import("../src/index.ts");
  const proposal = {
    roster: {
      seats: [
        { id: "dev-fe-01", role: "developer", lane: "frontend" },
        { id: "dev-be-01", role: "developer", lane: "backend" },
        { id: "qa-01", role: "qa", lane: "qa" },
      ],
    },
  } as never;
  expect(seatFor(proposal, "backend", new Set())).toBe("dev-be-01");
  expect(seatFor(proposal, "frontend", new Set())).toBe("dev-fe-01");
  expect(seatFor(proposal, "backend", new Set(["dev-be-01"]))).toBe("dev-fe-01"); // free seat, other lane
  expect(seatFor(proposal, "backend", new Set(["dev-be-01", "dev-fe-01"]))).toBeNull();
});

test("a re-proposed plan is decided by its newest card, not an older skipped one (live run: re-plan loop)", async () => {
  const rt = setup();
  const run = sprintPlanningRunner({ llm: llm(), host });
  await run.run({ rt, signal: sig() });
  const first = rt.repos.approvals.where({ project_id: rt.id, kind: "sprint_plan" })[0]!;
  resolveApproval(rt, first.id, { status: "skipped", response: {} });
  await run.run({ rt, signal: sig() }); // skipped → plan cleared
  await run.run({ rt, signal: sig() }); // → sprint 1 re-proposed
  const cards = rt.repos.approvals.where({ project_id: rt.id, kind: "sprint_plan" });
  expect(cards.length).toBe(2);
  const second = cards.find((c) => c.id !== first.id)!;
  expect(second.status).toBe("pending");
  resolveApproval(rt, second.id, { status: "approved", response: {} });
  const done = await run.run({ rt, signal: sig() });
  expect(done.next).toBe("sprint_active");
  expect(rt.repos.approvals.where({ project_id: rt.id, kind: "sprint_plan" }).length).toBe(2); // no third card
}, 60_000);
