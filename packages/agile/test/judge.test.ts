// Judge step (P8-11): per-question rulings, confidence floor → deadlock events, SME picks, replay caching.
import { expect, test } from "bun:test";
import type { z } from "zod";
import {
  applyDeadlockPicks,
  type DebateResult,
  Meeting,
  type MeetingEvent,
  type MeetingHost,
  MIN_CONFIDENCE,
  type Participant,
  runJudge,
  runKickoffDebate,
  type SpeakRequest,
  type Turn,
} from "../src/index.ts";

const p = (id: string, role: string): Participant => ({
  id,
  role,
  displayName: id.toUpperCase(),
  modelProfile: role,
  system: `sys:${id}`,
});

class JHost implements MeetingHost {
  events: MeetingEvent[] = [];
  turns: Turn[] = [];
  calls: string[] = [];
  structuredQ: unknown[] = [];
  constructor(recorded: Turn[] = []) {
    this.turns = [...recorded];
  }
  async speak(pr: Participant, req: SpeakRequest): Promise<string> {
    this.calls.push(req.purpose);
    if (req.purpose === "proposal") return `PROP-${pr.id}: postgres memory:m1`;
    if (req.purpose === "critique") return `Position: postgres file:db/pg.sql`;
    return `ack ${pr.id} memory:m1`;
  }
  async structured<S extends z.ZodTypeAny>(_pr: Participant, req: SpeakRequest, schema: S): Promise<z.infer<S>> {
    this.calls.push(req.purpose);
    return schema.parse(this.structuredQ.shift());
  }
  record(_id: string, _ctx: string, t: Turn): void {
    this.turns.push(t);
  }
  recorded(): Turn[] {
    return this.turns;
  }
  emit(e: MeetingEvent): void {
    this.events.push(e);
  }
}

const input = {
  projectName: "shop",
  problem: "orders",
  constraints: "constraint:C-1",
  ingestSummary: "ing",
  memoryPack: "memory:m1",
  roster: "roster",
  render: (n: string, v: Record<string, string>) => `${n}::${JSON.stringify(v)}`,
};

const qa = { id: "q1", question: "DB?", options: ["postgres", "sqlite"], proposed_by: [] };
const qb = { id: "q2", question: "Auth?", options: ["session", "jwt"], proposed_by: [] };

async function debated(): Promise<{ m: Meeting; h: JHost; r: DebateResult }> {
  const h = new JHost();
  const m = new Meeting(h, {
    id: "kickoff",
    kind: "debate",
    contextId: "kickoff",
    chair: p("sm", "scrum-master"),
    participants: [p("dev-1", "developer"), p("dev-2", "developer")],
  });
  h.structuredQ.push({ questions: [qa, qb], agreed: [] });
  const r = await runKickoffDebate(m, input);
  return { m, h, r };
}

test("confident rulings emit decision events and cache the raw ruling as a turn", async () => {
  const { m, h, r } = await debated();
  h.structuredQ.push({
    decisions: [
      {
        question_id: "q1",
        decision: "postgres",
        rationale: "repo already uses it",
        confidence: 0.9,
        dissent: [{ who: "DEV-2", argument: "sqlite is lighter" }],
      },
      { question_id: "q2", decision: "1", rationale: "session matches the monolith", confidence: 0.75, dissent: [] },
    ],
    summary: "keep boring",
  });
  const out = await runJudge(m, p("judge", "judge"), input, r);
  expect(out.summary).toBe("keep boring");
  expect(out.ruling.map((d) => [d.questionId, d.decision, d.custom])).toEqual([
    ["q1", "postgres", false],
    ["q2", "session", false],
  ]);
  expect(out.deadlocked).toEqual([]);
  expect(out.ruling[0]!.dissent).toEqual([{ who: "DEV-2", argument: "sqlite is lighter" }]);
  expect(m.turns.filter((t) => t.key.endsWith("/ruling/judge")).map((t) => t.speaker)).toEqual(["judge"]);
  const decisions = h.events.filter((e) => e.type === "meeting.decision");
  expect(decisions).toHaveLength(2);
  expect(out.ruling[1]!.decision).toBe("session"); // numbered stance "1" resolved against the option list
});

test("confidence below the floor emits meeting.deadlock with the options plus custom", async () => {
  const { m, h, r } = await debated();
  h.structuredQ.push({
    decisions: [
      { question_id: "q1", decision: "sqlite", rationale: "weak", confidence: 0.3, dissent: [] },
      { question_id: "q2", decision: "jwt", rationale: "fine", confidence: MIN_CONFIDENCE, dissent: [] },
    ],
    summary: "s",
  });
  const out = await runJudge(m, p("judge", "judge"), input, r);
  expect(out.deadlocked.map((d) => d.questionId)).toEqual(["q1"]);
  const dead = h.events.filter((e) => e.type === "meeting.deadlock");
  expect(dead).toHaveLength(1);
  expect(dead[0]!.payload).toEqual({ meetingId: "kickoff", question: "q1", options: ["postgres", "sqlite", "custom"] });
});

test("a decision that is not one of the options is marked custom", async () => {
  const { m, h, r } = await debated();
  h.structuredQ.push({
    decisions: [
      { question_id: "q1", decision: "cockroachdb", rationale: "future-proof", confidence: 0.8, dissent: [] },
    ],
    summary: "s",
  });
  const out = await runJudge(m, p("judge", "judge"), input, r);
  expect(out.ruling[0]).toMatchObject({ decision: "cockroachdb", custom: true });
});

test("SME picks become turns and full-confidence decisions; re-applying is a no-op", async () => {
  const { m, h, r } = await debated();
  h.structuredQ.push({
    decisions: [{ question_id: "q1", decision: "x", rationale: "coin flip", confidence: 0.2, dissent: [] }],
    summary: "s",
  });
  await runJudge(m, p("judge", "judge"), input, r);
  const picks = applyDeadlockPicks(m, { q1: "2" }, r);
  expect(picks[0]).toMatchObject({ decision: "sqlite", custom: false, confidence: 1 });
  const smeTurns = m.turns.filter((t) => t.speaker === "sme" && t.key.includes("sme-decision"));
  expect(smeTurns).toHaveLength(1);
  applyDeadlockPicks(m, { q1: "2" }, r); // re-apply must not double-record
  expect(m.turns.filter((t) => t.key.includes("sme-decision"))).toHaveLength(1);
  expect(() => applyDeadlockPicks(m, { nope: "x" }, r)).toThrow("unknown question: nope");
  expect(h.events.filter((e) => e.type === "meeting.decision" && e.payload.confidence === 1)).toHaveLength(1);
});

test("resume replays the cached ruling without a second judge call", async () => {
  const { m, h, r } = await debated();
  h.structuredQ.push({
    decisions: [{ question_id: "q1", decision: "postgres", rationale: "boring", confidence: 0.9, dissent: [] }],
    summary: "s",
  });
  const judge = p("judge", "judge");
  await runJudge(m, judge, input, r);
  const callsBefore = h.calls.length;
  const again = await runJudge(new Meeting(h, m.spec), judge, input, r);
  expect(h.calls).toHaveLength(callsBefore);
  expect(again.ruling[0]!.decision).toBe("postgres");
});
