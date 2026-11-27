// Kickoff debate flow (P8-10, TA §15.1): structure, no-peeking, evidence rule, clustering, convergence, resume.
import { expect, test } from "bun:test";
import type { z } from "zod";
import {
  Meeting,
  type MeetingEvent,
  type MeetingHost,
  type OpenQuestion,
  type Participant,
  resolveStance,
  runKickoffDebate,
  type SpeakRequest,
  type Turn,
} from "../src/index.ts";

const p = (id: string, role: string, lane?: string): Participant => ({
  id,
  role,
  lane,
  displayName: id.toUpperCase(),
  modelProfile: role,
  system: `sys:${id}`,
});

class DHost implements MeetingHost {
  events: MeetingEvent[] = [];
  turns: Turn[];
  calls: { speaker: string; prompt: string; purpose: string }[] = [];
  structuredQ: unknown[] = [];
  constructor(script: (p: Participant, req: SpeakRequest) => string, recorded: Turn[] = []) {
    this.script = script;
    this.turns = [...recorded];
  }
  script: (p: Participant, req: SpeakRequest) => string;
  async speak(pr: Participant, req: SpeakRequest): Promise<string> {
    this.calls.push({ speaker: pr.id, prompt: req.prompt, purpose: req.purpose });
    return this.script(pr, req);
  }
  async structured<S extends z.ZodTypeAny>(pr: Participant, req: SpeakRequest, schema: S): Promise<z.infer<S>> {
    this.calls.push({ speaker: pr.id, prompt: req.prompt, purpose: req.purpose });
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

const render = (name: string, vars: Record<string, string>) =>
  `${name}::${Object.entries(vars)
    .map(([k, v]) => `${k}=${v}`)
    .join("|")}`;

const input = (over: object = {}) => ({
  projectName: "shop",
  problem: "build an order tracker",
  constraints: "constraint:C-1 budget",
  ingestSummary: "12 files, postgres",
  memoryPack: "memory:m1",
  roster: "sm, dev-1, dev-2",
  render,
  ...over,
});

const mk = (recorded: Turn[] = []): { m: Meeting; h: DHost } => {
  const h = new DHost((pr, req) => {
    if (req.purpose === "ack") return "Position: understood — biggest risk is cache stampede memory:m1";
    if (req.purpose === "proposal") return `PROP-${pr.id}: use postgres, schema file:db/pg.sql`;
    if (req.purpose === "critique") return `Position: postgres because boring and already here file:db/pg.sql`;
    return `plain from ${pr.id}`;
  }, recorded);
  const m = new Meeting(h, {
    id: "kickoff",
    kind: "debate",
    contextId: "kickoff",
    chair: p("sm", "scrum-master"),
    participants: [p("dev-1", "developer", "backend"), p("dev-2", "developer", "frontend")],
  });
  return { m, h };
};

const q1: OpenQuestion = { id: "q1", question: "Which database?", options: ["postgres", "sqlite"], proposed_by: [] };

test("resolveStance maps tokens to options by index, exact or unique substring", () => {
  const opts = ["postgres", "Postgres + pgvector", "sqlite"];
  expect(resolveStance("1", opts)).toBe("postgres");
  expect(resolveStance("SQLite", opts)).toBe("sqlite");
  expect(resolveStance("pgvector", opts)).toBe("Postgres + pgvector");
  expect(resolveStance("postgres", opts)).toBe("postgres");
  expect(resolveStance("custom", opts)).toBeNull();
  expect(resolveStance(undefined, opts)).toBeNull();
  // phrases (live run): the option the phrase names; a stray word never resolves
  expect(resolveStance("The implementation must use SQLite", opts)).toBe("sqlite");
  expect(resolveStance("Postgres + pgvector for search", opts)).toBe("Postgres + pgvector");
  expect(resolveStance("The", ["Vanilla JS + plain HTML (theme-free)", "React"])).toBeNull();
  expect(resolveStance("postgres or sqlite", opts)).toBeNull();
});

test("happy path: rounds 0→2, clustering recorded, unanimous round 2 ends the critique loop", async () => {
  const { m, h } = mk();
  h.structuredQ.push({ questions: [q1], agreed: ["monorepo layout"] });
  const r = await runKickoffDebate(m, input());
  expect(r.agreed).toEqual(["monorepo layout"]);
  expect(r.convergence.get("q1")).toBe("postgres");
  expect(r.evidenceless).toEqual([]);
  expect(h.calls.filter((c) => c.purpose === "ack")).toHaveLength(2);
  expect(h.calls.filter((c) => c.purpose === "critique")).toHaveLength(2);
  expect(h.calls.filter((c) => c.purpose === "cluster")).toHaveLength(1);
  expect(m.turns.map((t) => t.key)).toEqual([
    "0/brief/sm",
    "0/brief/dev-1",
    "0/brief/dev-2",
    "1/-/dev-1",
    "1/-/dev-2",
    "2/cluster/sm",
    "2/agenda/sm",
    "2/q1/dev-1",
    "2/q1/dev-2",
  ]);
});

test("round 1 proposals never see a peer's proposal; round 2 critiques see positions of the same question", async () => {
  const { m, h } = mk();
  h.structuredQ.push({ questions: [q1], agreed: [] });
  await runKickoffDebate(m, input());
  const proposals = h.calls.filter((c) => c.purpose === "proposal");
  expect(proposals).toHaveLength(2);
  expect(proposals[0]!.prompt).not.toContain("PROP-dev-2");
  expect(proposals[1]!.prompt).not.toContain("PROP-dev-1");
  const crits = h.calls.filter((c) => c.purpose === "critique");
  expect(crits[1]!.prompt).toContain("DEV-1 — position postgres");
});

test("evidence nudge: uncited proposal gets one retry; still-empty lands in evidenceless and is not dropped", async () => {
  const { m, h } = mk();
  const base = h.script;
  const host = new DHost((pr, req) => {
    if (req.purpose === "proposal" && pr.id === "dev-1") return "PROP-dev-1: use postgres because boring";
    if (req.purpose === "proposal-evidence") return "1) file:db/pg.sql 2) memory:m2 3) graph:n7";
    return base(pr, req);
  });
  const m2 = new Meeting(host, m.spec);
  host.structuredQ.push({ questions: [q1], agreed: [] });
  const r = await runKickoffDebate(m2, input());
  expect(r.evidenceless).toEqual([]);
  const clusterCall = host.calls.find((c) => c.purpose === "cluster")!;
  expect(clusterCall.prompt).toContain("1) file:db/pg.sql");
  expect(m2.turns.some((t) => t.key === "1/evidence/dev-1")).toBe(true);

  const host2 = new DHost((_pr, req) =>
    req.purpose.startsWith("proposal") ? "no evidence at all" : `x ${req.purpose} file:a`,
  );
  const m3 = new Meeting(host2, m.spec);
  host2.structuredQ.push({ questions: [q1], agreed: [] });
  const r2 = await runKickoffDebate(m3, input());
  expect(r2.evidenceless.sort()).toEqual(["dev-1", "dev-2"]);
});

test("split positions keep the question open until the round budget runs out", async () => {
  const { m, h } = mk();
  h.script = (pr, req) =>
    req.purpose === "critique"
      ? `Position: ${pr.id === "dev-1" ? "postgres" : "sqlite"} file:db/${pr.id}`
      : "fallback memory:m9";
  h.structuredQ.push({ questions: [q1], agreed: [] });
  const r = await runKickoffDebate(m, input({ maxCritiqueRounds: 2 }));
  expect(r.convergence.get("q1")).toBeNull();
  const rounds = [...new Set(m.turns.filter((t) => t.key.includes("/q1/")).map((t) => t.round))];
  expect(rounds).toEqual([2, 3]);
});

test("questions clamp to maxQuestions in both the render var and the result", async () => {
  const { m, h } = mk();
  const many = ["a", "b", "c", "d", "e"].map((id) => ({ id, question: `q-${id}`, options: ["x", "y"] }));
  h.structuredQ.push({ questions: many, agreed: [] });
  const r = await runKickoffDebate(m, input({ maxQuestions: 3 }));
  expect(h.calls.find((c) => c.purpose === "cluster")!.prompt).toContain("max_questions=3");
  expect(r.questions.map((q) => q.id)).toEqual(["a", "b", "c"]);
});

test("resume: every turn and the cluster replay from the host store; no model call is paid twice", async () => {
  const recorded: Turn[] = [
    { key: "0/brief/sm", round: 0, speaker: "sm", text: "brief", evidence: [], ts: 1 },
    {
      key: "0/brief/dev-1",
      round: 0,
      speaker: "dev-1",
      text: "Position: understood — risk A memory:m1",
      evidence: ["memory:m1"],
      ts: 2,
    },
    {
      key: "0/brief/dev-2",
      round: 0,
      speaker: "dev-2",
      text: "Position: understood — risk B memory:m2",
      evidence: ["memory:m2"],
      ts: 3,
    },
    { key: "1/-/dev-1", round: 1, speaker: "dev-1", text: "PROP file:db/a", evidence: ["file:db/a"], ts: 4 },
    { key: "1/-/dev-2", round: 1, speaker: "dev-2", text: "PROP file:db/b", evidence: ["file:db/b"], ts: 5 },
    {
      key: "2/cluster/sm",
      round: 2,
      speaker: "sm",
      text: JSON.stringify({ questions: [q1], agreed: [] }),
      evidence: [],
      ts: 6,
    },
    { key: "2/agenda/sm", round: 2, speaker: "sm", text: "agenda", evidence: [], ts: 7 },
    {
      key: "2/q1/dev-1",
      round: 2,
      speaker: "dev-1",
      text: "Position: postgres file:db/a",
      stance: "postgres",
      evidence: ["file:db/a"],
      ts: 8,
    },
    {
      key: "2/q1/dev-2",
      round: 2,
      speaker: "dev-2",
      text: "Position: postgres file:db/b",
      stance: "postgres",
      evidence: ["file:db/b"],
      ts: 9,
    },
  ];
  const { m, h } = mk(recorded);
  const r = await runKickoffDebate(m, input());
  expect(h.calls).toHaveLength(0);
  expect(h.structuredQ).toHaveLength(0);
  expect(r.convergence.get("q1")).toBe("postgres");
  expect(m.turns.filter((t) => t.key === "2/cluster/sm")).toHaveLength(1);
  expect(h.events.filter((e) => e.type === "meeting.started")).toHaveLength(0);
});

test("evidence nudges carry the brief, the question and the speaker's own answer (live run: model changed topic)", async () => {
  const { m } = mk();
  const host = new DHost((pr, req) => {
    if (req.purpose === "proposal" && pr.id === "dev-1") return "PROP-dev-1: use postgres because boring";
    if (req.purpose === "critique" && pr.id === "dev-2") return "Position: sqlite since it is one file";
    if (req.purpose === "ack") return "Position: ok memory:m1";
    if (req.purpose === "proposal") return "PROP file:db/a";
    if (req.purpose === "critique") return "Position: postgres file:db/a";
    return "constraint:C-1";
  });
  const m2 = new Meeting(host, m.spec);
  host.structuredQ.push({ questions: [q1], agreed: [] });
  await runKickoffDebate(m2, input());
  const pn = host.calls.find((c) => c.purpose === "proposal-evidence")!.prompt;
  expect(pn).toContain("kickoff-brief::");
  expect(pn).toContain("PROP-dev-1: use postgres because boring");
  const cn = host.calls.find((c) => c.purpose === "critique-evidence")!.prompt;
  expect(cn).toContain("kickoff-brief::");
  expect(cn).toContain("Which database?");
  expect(cn).toContain("Position: sqlite since it is one file");
  expect(cn).toContain("do not change topic");
});
