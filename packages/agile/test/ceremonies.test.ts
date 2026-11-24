// Review + retro + grooming (P9-11): coverage math, md rendering, prompt injection, groom ops.
import { expect, test } from "bun:test";
import type { z } from "zod";
import {
  agreementsPrompt,
  type Backlog,
  groomBacklog,
  Meeting,
  type MeetingEvent,
  type MeetingHost,
  type Participant,
  type Retro,
  renderRetroMd,
  renderReviewMd,
  reqCoverage,
  runReview,
  type SpeakRequest,
  type Turn,
} from "../src/index.ts";

const p = (id: string, role = "developer"): Participant => ({
  id,
  role,
  displayName: id.toUpperCase(),
  modelProfile: "dev",
  system: "",
});

class Host implements MeetingHost {
  events: MeetingEvent[] = [];
  turns: Turn[] = [];
  structuredAnswers: Record<string, object> = {};
  async speak(): Promise<string> {
    return "ok";
  }
  async structured<S extends z.ZodTypeAny>(pr: Participant, _r: SpeakRequest, _s: S): Promise<z.infer<S>> {
    return this.structuredAnswers[pr.id] as z.infer<S>;
  }
  record(_m: string, _c: string, t: Turn): void {
    this.turns.push(t);
  }
  recorded(): Turn[] {
    return this.turns;
  }
  emit(e: MeetingEvent): void {
    this.events.push(e);
  }
}

test("reqCoverage", () => {
  const c = reqCoverage(
    ["REQ-001", "REQ-002", "REQ-003"],
    [
      { id: "T-001", title: "a", reqIds: ["REQ-001"], status: "done" },
      { id: "T-002", title: "b", reqIds: ["REQ-002"], status: "unfinished" },
    ],
  );
  expect([c.covered, c.missing]).toEqual([["REQ-001"], ["REQ-002", "REQ-003"]]);
});

test("review md: demos, coverage, verdicts and deferred (unfinished + degraded + uncovered)", () => {
  const md = renderReviewMd({
    sprint: 2,
    at: "2026-11-25",
    tasks: [
      { id: "T-001", title: "api", reqIds: ["REQ-001"], status: "done", demo: "curl POST /orders", result: "passed" },
      { id: "T-002", title: "ui", reqIds: ["REQ-002"], status: "unfinished" },
    ],
    prdReqIds: ["REQ-001", "REQ-002", "REQ-040"],
    degraded: ["no_embeddings"],
    opinions: { "dev-1": { verdict: "extend", notes: ["ui slips"] }, "qa-1": { verdict: "accept", notes: [] } },
    names: { "dev-1": "Dev One", "qa-1": "QA" },
  });
  expect(md).toContain("# Sprint review · sprint 2");
  expect(md).toContain("| T-001 | curl POST /orders | passed |");
  expect(md).toContain("REQ-040 has no merged task");
  expect(md).toContain("degraded: no_embeddings");
  expect(md).toContain("T-002 ui (unfinished)");
  expect(md).toContain("Dev One: **extend** — ui slips");
});

test("runReview: structured verdicts from each seat and review.md write", async () => {
  const host = new Host();
  host.structuredAnswers = {
    "dev-1": { verdict: "accept", notes: [] },
    "qa-1": { verdict: "accept", notes: ["add flaky run"] },
  };
  const m = new Meeting(host, {
    id: "review-2",
    kind: "review",
    contextId: "review-2",
    chair: p("sm", "scrum_master"),
    participants: [p("dev-1"), p("qa-1", "qa")],
  });
  const files = new Map<string, string>();
  const r = await runReview(m, {
    sprint: 2,
    tasks: [{ id: "T-001", title: "api", reqIds: ["REQ-001"], status: "done", demo: "d", result: "passed" }],
    prdReqIds: ["REQ-001"],
    degraded: [],
    render: (n, v) => `${n}:${v.sprint}`,
    write: (path, c) => files.set(path, c),
    now: "2026-11-25T10:00:00Z",
  });
  expect(r.path).toBe(".team-memory/sprints/sprint-02/review.md");
  expect(files.get(r.path)).toContain("QA-1: **accept** — add flaky run");
  expect(host.turns.some((t) => t.key === "1/review/sm")).toBe(true);
});

test("retro renders sections and dedup'd agreements prompt", () => {
  const rounds: Record<string, Retro> = {
    "dev-1": { wentWell: ["pairing"], wentBadly: ["flaky ci"], agreements: ["no sleeps in tests", "rebase daily"] },
    "dev-2": { wentWell: [], wentBadly: ["flaky ci"], agreements: ["rebase daily"] },
  };
  const md = renderRetroMd(1, "2026-11-25", rounds, { "dev-1": "D1", "dev-2": "D2" });
  expect(md).toContain("## What went badly\n- flaky ci\n- flaky ci");
  expect(md).toContain("**D1**");
  const prompt = agreementsPrompt(rounds);
  expect(prompt.split("\n")).toEqual([
    "Team agreements from the last retro:",
    "- no sleeps in tests",
    "- rebase daily",
  ]);
  expect(agreementsPrompt({})).toBe("");
});

test("groomBacklog: reestimate/split/drop/reorder with notes and safe skips", () => {
  const backlog = {
    epics: [
      {
        id: "E-1",
        title: "Orders",
        stories: [
          {
            id: "S-1",
            title: "core",
            req_ids: [],
            tasks: [
              {
                id: "T-001",
                title: "schema",
                req_ids: ["REQ-001"],
                lane: "backend" as const,
                depends_on: [],
                contracts: [],
                allowed_paths: ["a/**"],
                acceptance: ["x"],
                estimate: "M" as const,
              },
              {
                id: "T-002",
                title: "api",
                req_ids: ["REQ-001"],
                lane: "backend" as const,
                depends_on: ["T-001"],
                contracts: [],
                allowed_paths: ["b/**"],
                acceptance: ["y"],
                estimate: "L" as const,
              },
            ],
          },
        ],
      },
    ],
  } as unknown as Backlog;
  const out = groomBacklog(backlog, [
    { op: "reestimate", id: "T-002", estimate: "M" },
    {
      op: "split",
      id: "T-001",
      into: [
        { title: "ddl", estimate: "S" },
        { title: "migrate", estimate: "S" },
      ],
    },
    { op: "reorder", id: "T-002", before: "T-003" },
    { op: "drop", id: "T-999", reason: "gone" },
  ]);
  const ids = out.backlog.epics[0]!.stories[0]!.tasks.map((t) => t.id);
  expect(ids).toEqual(["T-002", "T-003", "T-004"]); // split children numbered after the max (T-002 → T-003, T-004)
  expect(out.backlog.epics[0]!.stories[0]!.tasks.find((t) => t.id === "T-002")!.estimate).toBe("M");
  expect(out.notes).toEqual(["T-001 split into T-003, T-004", "unknown id T-999 — skipped"]);
});
