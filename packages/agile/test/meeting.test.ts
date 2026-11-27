// Generic meeting engine (P8-09, TA §15.1/§18): structure, replay, evidence/stance extraction, events.
import { expect, test } from "bun:test";
import type { z } from "zod";
import {
  EVIDENCE_RE,
  extractEvidence,
  extractStance,
  Meeting,
  MeetingAborted,
  type MeetingEvent,
  type MeetingHost,
  type MeetingSpec,
  type Participant,
  type Turn,
} from "../src/index.ts";

const p = (id: string, over: Partial<Participant> = {}): Participant => ({
  id,
  role: "dev",
  displayName: id.toUpperCase(),
  modelProfile: "dev",
  system: `sys:${id}`,
  ...over,
});

class FakeHost implements MeetingHost {
  events: MeetingEvent[] = [];
  recordedTurns: Turn[] = [];
  calls: { speaker: string; prompt: string; purpose: string }[] = [];
  answers = new Map<string, string>();
  queued: string[] = [];
  signal?: AbortSignal;
  constructor(recorded: Turn[] = []) {
    this.recordedTurns = [...recorded];
  }
  async speak(pr: Participant, req: { prompt: string; purpose: string }): Promise<string> {
    this.calls.push({ speaker: pr.id, prompt: req.prompt, purpose: req.purpose });
    return this.answers.get(pr.id) ?? `answer from ${pr.id}`;
  }
  async structured<S extends z.ZodTypeAny>(pr: Participant, req: { prompt: string }, schema: S): Promise<z.infer<S>> {
    return schema.parse(JSON.parse(await this.speak(pr, { ...req, purpose: "structured" })));
  }
  record(_meetingId: string, _contextId: string, turn: Turn): void {
    this.recordedTurns.push(turn);
    this.events.push({
      type: "meeting.turn",
      agentId: turn.speaker,
      payload: {
        meetingId: _meetingId,
        round: turn.round,
        ...(turn.question ? { question: turn.question } : {}),
        ...(turn.stance ? { stance: turn.stance } : {}),
        text: turn.text,
        ...(turn.evidence.length ? { evidence: turn.evidence } : {}),
      },
    });
  }
  recorded(): Turn[] {
    return this.recordedTurns;
  }
  emit(ev: MeetingEvent): void {
    this.events.push(ev);
  }
  interjections(): string[] {
    const out = this.queued;
    this.queued = [];
    return out;
  }
}

const spec = (over: Partial<MeetingSpec> = {}): MeetingSpec => ({
  id: "kickoff",
  kind: "debate",
  contextId: "kickoff",
  chair: p("sm", { role: "scrum-master" }),
  participants: [p("dev-1"), p("dev-2")],
  ...over,
});

test("extractEvidence collects typed references, deduped and punctuation-trimmed", () => {
  expect(extractEvidence("see file:src/a.ts and graph:node-12; again file:src/a.ts.")).toEqual([
    "file:src/a.ts",
    "graph:node-12",
  ]);
  expect(extractEvidence("dataset:profile-3, constraint:C-2 and doc:PRD.md plus memory:m4")).toEqual([
    "dataset:profile-3",
    "constraint:C-2",
    "doc:PRD.md",
    "memory:m4",
  ]);
  expect(extractEvidence("no refs here")).toEqual([]);
  expect(EVIDENCE_RE.source.length).toBeGreaterThan(0);
});

test("extractStance finds the first explicit position line, normalised", () => {
  expect(extractStance("Position: B\nbecause reasons")).toBe("B");
  expect(extractStance("- **Stance:** option-2\nrest")).toBe("2");
  expect(extractStance("I maintain my position: **Option 1: Vanilla JavaScript + Plain HTML**.")).toBe("1");
  expect(extractStance("**Position:** The implementation must use SQLite because it is one file.")).toBe(
    "The implementation must use SQLite",
  );
  expect(extractStance("Position: FastAPI + SQLite since the brief says so")).toBe("FastAPI + SQLite");
  expect(extractStance("Position: 2. sqlite")).toBe("2");
  expect(extractStance("I choose A")).toBe("A");
  expect(extractStance("verbose prose with the word position: not anchored")).toBeUndefined();
});

test("a fresh meeting emits started once; turns get stable keys and are recorded", async () => {
  const host = new FakeHost();
  const m = new Meeting(host, spec());
  host.answers.set("dev-1", "Stance: alpha\nbacked by file:src/x.ts");
  const t = await m.turn(p("dev-1"), "propose", { round: 1, purpose: "proposal" });
  expect(t.key).toBe("1/-/dev-1");
  expect(t.stance).toBe("alpha");
  expect(t.evidence).toEqual(["file:src/x.ts"]);
  expect(m.turns.map((x) => x.key)).toEqual(["1/-/dev-1"]);
  expect(host.recordedTurns).toEqual([t]);
  expect(host.events.filter((e) => e.type === "meeting.started")).toHaveLength(1);
  expect(host.events.some((e) => e.type === "meeting.turn")).toBe(true);
});

test("record:false answers without persisting (scratch prompts)", async () => {
  const host = new FakeHost();
  const m = new Meeting(host, spec());
  await m.turn(p("dev-1"), "draft summary", { round: 2, purpose: "chair-summary", record: false });
  expect(host.recordedTurns).toHaveLength(0);
  expect(m.turns).toHaveLength(0);
});

test("resume replays recorded turns by key instead of re-asking the model", async () => {
  const prev: Turn = {
    key: "1/-/dev-1",
    round: 1,
    speaker: "dev-1",
    text: "recorded before the crash",
    evidence: [],
    ts: 5,
  };
  const host = new FakeHost([prev]);
  const m = new Meeting(host, spec());
  m.start();
  expect(host.events.filter((e) => e.type === "meeting.started")).toHaveLength(0); // first run emitted it
  expect(m.turns).toEqual([prev]);
  const t = await m.turn(p("dev-1"), "propose", { round: 1, purpose: "proposal" });
  expect(t).toBe(prev);
  expect(host.calls).toHaveLength(0);
});

test("independent round: parallel, prompt sees no peers; dependent round sees earlier answers", async () => {
  const host = new FakeHost();
  const m = new Meeting(host, spec());
  const seen: string[][] = [];
  const prompt = (_x: Participant, earlier: Turn[]) => {
    seen.push(earlier.map((t) => t.speaker));
    return "answer";
  };
  await m.round(m.spec.participants, { round: 1, purpose: "proposal", independent: true, prompt });
  expect(seen).toEqual([[], []]);
  expect(host.calls).toHaveLength(2);
  seen.length = 0;
  host.calls.length = 0;
  await m.round(m.spec.participants, { round: 2, question: "q1", purpose: "critique", prompt });
  expect(seen).toEqual([[], ["dev-1"]]);
  expect(host.calls.map((c) => c.purpose)).toEqual(["critique", "critique"]);
  expect(m.turns.every((t) => t.key.startsWith("1/") || t.key.startsWith("2/q1/"))).toBe(true);
});

test("SME interjections become turns by sme and drain the queue", () => {
  const host = new FakeHost();
  host.queued = ["clarification one", "clarification two"];
  const m = new Meeting(host, spec());
  const drained = m.drainInterjections(2);
  expect(drained.map((t) => [t.speaker, t.round, t.text])).toEqual([
    ["sme", 2, "clarification one"],
    ["sme", 2, "clarification two"],
  ]);
  expect(host.interjections()).toEqual([]);
  expect(m.turns).toEqual(drained);
});

test("decision, deadlock and end emit the matching meeting.* events", () => {
  const host = new FakeHost();
  const m = new Meeting(host, spec());
  m.decision("q1", "B", 0.8, "cheaper, evidence:file:a.ts");
  m.deadlock("q2", ["A", "B", "custom"]);
  m.end("decisions/kickoff.md");
  expect(host.events.map((e) => e.type)).toEqual(["meeting.decision", "meeting.deadlock", "meeting.ended"]);
});

test("abort signal stops the meeting before paying for a turn", async () => {
  const ac = new AbortController();
  const host = new FakeHost();
  host.signal = ac.signal;
  const m = new Meeting(host, spec());
  ac.abort();
  await expect(m.turn(p("dev-1"), "propose", { round: 1, purpose: "proposal" })).rejects.toBeInstanceOf(MeetingAborted);
  expect(host.calls).toHaveLength(0);
});

test("render uses display names, tags stances, and shows the SME label", () => {
  const host = new FakeHost();
  const m = new Meeting(host, spec());
  m.add({ key: "1/-/dev-1", round: 1, speaker: "dev-1", text: "Position: B", stance: "B", evidence: [], ts: 1 });
  m.add({ key: "1/sme/1", round: 1, speaker: "sme", text: "budget is capped", evidence: [], ts: 2 });
  expect(m.render()).toBe("### DEV-1 — position B\nPosition: B\n\n### SME (human)\nbudget is capped");
});

test("participant lookup rejects non-members; everyone is chair-first", () => {
  const m = new Meeting(new FakeHost(), spec());
  expect(m.everyone.map((x) => x.id)).toEqual(["sm", "dev-1", "dev-2"]);
  expect(m.participant("dev-2").displayName).toBe("DEV-2");
  expect(() => m.participant("ghost")).toThrow("not a participant: ghost");
});

test("with a verifier, invented citations are split off as unverified and don't count as evidence", async () => {
  const host = new FakeHost() as FakeHost & { verifyEvidence(ref: string): boolean };
  host.verifyEvidence = (ref) => ref === "file:api/books.py";
  const m = new Meeting(host, spec());
  host.answers.set("dev-1", "Stance: A\nsee file:api/books.py and doc:architecture.md and file:src/streamEngine.ts");
  const t = await m.turn(p("dev-1"), "propose", { round: 1, purpose: "proposal" });
  expect(t.evidence).toEqual(["file:api/books.py"]);
  expect(t.unverified).toEqual(["doc:architecture.md", "file:src/streamEngine.ts"]);
  host.answers.set("dev-2", "Stance: B\nper doc:architecture.md");
  const u = await m.turn(p("dev-2"), "propose", { round: 1, purpose: "proposal" });
  expect([u.evidence, u.unverified]).toEqual([[], ["doc:architecture.md"]]);
});
