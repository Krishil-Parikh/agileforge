// ADR writer (P8-12): one file per ruling under .team-memory/decisions/, vault frontmatter, checkpoint payload.
import { expect, test } from "bun:test";
import type { z } from "zod";
import {
  applyDeadlockPicks,
  type DecisionSink,
  Meeting,
  type MeetingEvent,
  type MeetingHost,
  type Participant,
  runJudge,
  runKickoffDebate,
  type SpeakRequest,
  type Turn,
  writeKickoffDecisions,
} from "../src/index.ts";

const p = (id: string, role: string): Participant => ({
  id,
  role,
  displayName: id.toUpperCase(),
  modelProfile: role,
  system: "",
});

class Host implements MeetingHost {
  calls = 0;
  turns: Turn[] = [];
  structuredQ: unknown[] = [];
  async speak(pr: Participant, _req: SpeakRequest): Promise<string> {
    this.calls++;
    return `Position: postgres file:db/${pr.id}`;
  }
  async structured<S extends z.ZodTypeAny>(_pr: Participant, _req: SpeakRequest, schema: S): Promise<z.infer<S>> {
    return schema.parse(this.structuredQ.shift());
  }
  record(_id: string, _ctx: string, t: Turn): void {
    this.turns.push(t);
  }
  recorded(): Turn[] {
    return this.turns;
  }
  emit(_e: MeetingEvent): void {}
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

test("one ADR per ruling, ordered, with vault frontmatter and decision content", async () => {
  const h = new Host();
  const m = new Meeting(h, {
    id: "kickoff",
    kind: "debate",
    contextId: "kickoff",
    chair: p("sm", "scrum-master"),
    participants: [p("dev-1", "developer")],
  });
  h.structuredQ.push({
    questions: [
      { id: "q1", question: "Which database?", options: ["postgres", "sqlite"], proposed_by: ["dev-1"] },
      { id: "q2", question: "Auth strategy?", options: ["session", "jwt"], proposed_by: [] },
    ],
    agreed: ["monorepo"],
  });
  const debate = await runKickoffDebate(m, input);
  h.structuredQ.push({
    decisions: [
      {
        question_id: "q1",
        decision: "postgres",
        rationale: "repo already uses it",
        confidence: 0.9,
        dissent: [{ who: "DEV-1", argument: "sqlite lighter" }],
      },
      { question_id: "q2", decision: "jwt", rationale: "stateless", confidence: 0.7, dissent: [] },
    ],
    summary: "boring wins",
  });
  const outcome = await runJudge(m, p("judge", "judge"), input, debate);
  const files = new Map<string, string>();
  let checkpoint: { kind: string; payload: Record<string, unknown> } | null = null;
  const sink: DecisionSink = {
    write: (path, content) => files.set(path, content),
    checkpoint: (kind, payload) => (checkpoint = { kind, payload }),
  };
  const paths = writeKickoffDecisions(sink, debate, [...outcome.ruling], {
    projectName: "shop",
    meetingId: "kickoff",
    now: "2026-11-25T10:12:00Z",
    startId: 7,
  });
  expect(paths).toEqual([
    ".team-memory/decisions/0007-which-database.md",
    ".team-memory/decisions/0008-auth-strategy.md",
  ]);
  const first = files.get(paths[0]!)!;
  expect(first).toContain("id: dec-0007");
  expect(first).toContain("type: decision");
  expect(first).toContain("provenance: debate_judge");
  expect(first).toContain('valid_from: "2026-11-25T10:12:00Z"');
  expect(first).toContain("# dec-0007: Which database?");
  expect(first).toContain("**Decided:** postgres · confidence 0.90");
  expect(first).toContain("postgres (raised by dev-1)");
  expect(first).toContain("- DEV-1: sqlite lighter");
  expect(first).toContain("- dev-1: postgres — evidence: file:db/dev-1");
  expect(files.get(paths[1]!)!).toContain("- none recorded");

  expect(checkpoint!.kind).toBe("post_kickoff_debate");
  const cp = checkpoint!.payload;
  expect(cp.meetingId).toBe("kickoff");
  expect(cp.agreed).toEqual(["monorepo"]);
  expect(cp.adrPaths).toEqual(paths);
  expect(cp.decisions).toEqual([
    { question: "q1", decision: "postgres", confidence: 0.9 },
    { question: "q2", decision: "jwt", confidence: 0.7 },
  ]);
});

test("SME deadlock picks are written with sme_input provenance", async () => {
  const h = new Host();
  const m = new Meeting(h, {
    id: "kickoff",
    kind: "debate",
    contextId: "kickoff",
    chair: p("sm", "scrum-master"),
    participants: [p("dev-1", "developer"), p("dev-2", "developer")],
  });
  h.structuredQ.push({
    questions: [{ id: "q1", question: "DB?", options: ["postgres", "sqlite"], proposed_by: [] }],
    agreed: [],
  });
  const debate = await runKickoffDebate(m, input);
  h.structuredQ.push({
    decisions: [{ question_id: "q1", decision: "hmm", rationale: "coin flip", confidence: 0.2, dissent: [] }],
    summary: "s",
  });
  await runJudge(m, p("judge", "judge"), input, debate);
  const picked = applyDeadlockPicks(m, { q1: "sqlite" }, debate);
  const files = new Map<string, string>();
  writeKickoffDecisions({ write: (path, c) => files.set(path, c), checkpoint: () => {} }, debate, picked, {
    projectName: "shop",
    meetingId: "kickoff",
    now: "2026-11-25T11:00:00Z",
  });
  const adr = files.get(".team-memory/decisions/0001-db.md")!;
  expect(adr).toContain("provenance: sme_input");
  expect(adr).toContain("**Decided:** sqlite · confidence 1.00");
  expect(adr).toContain("SME resolved the deadlock.");
});
