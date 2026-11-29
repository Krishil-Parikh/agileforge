// P8-18 phase runners: TeamForming, Kickoff (debate→judge→ADR), DocsDraft, SMEReview — stub LLM, real vault.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDoc, putDoc } from "@agileforge/docs";
import type { LLMClient } from "@agileforge/llm";
import { loadReview, saveReview } from "../src/docs-phase.ts";
import {
  docsDraftRunner,
  docsFs,
  ensureRepo,
  kickoffRunner,
  ProjectHub,
  type Roster,
  readProjectInput,
  resolveApproval,
  smeReviewRunner,
  teamFormingRunner,
  writeProjectInput,
} from "../src/index.ts";

/** Seed an approved team proposal (as teamForming + SME approval would leave it). */
function seedTeam(rt: ReturnType<typeof project>["rt"], seats: Roster["seats"]): void {
  writeProjectInput(rt, "team_proposal", {
    complexity: { score: 5, parts: {}, signals: {} },
    roster: { score: 5, developers: 1, maxParallel: 1, couplingNote: null, lanes: {}, seats },
    approved: true,
    edits: [],
  });
}

function project() {
  const home = mkdtempSync(join(tmpdir(), "af-ph-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "shop",
    problemStatement: "order tracker with a postgres backend and a react UI",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureRepo(rt);
  return { hub, rt };
}

/** LLM stub answering only complete/structured by attribution.purpose (exact, then before a colon, then *). */
function stubLLM(byPurpose: Record<string, string | (() => unknown)>): LLMClient {
  const pick = (purpose: string) =>
    byPurpose[purpose] ??
    byPurpose[purpose.split(":")[0] ?? purpose] ??
    byPurpose["*"] ??
    "Position: understood file:x";
  const text = (purpose: string): string => {
    const v = pick(purpose);
    if (typeof v !== "function") return v;
    const x = v();
    return typeof x === "string" ? x : JSON.stringify(x);
  };
  return {
    async complete(req: { attribution: { purpose: string } }) {
      return {
        message: { role: "assistant", content: [{ type: "text", text: text(req.attribution.purpose) }] },
        usage: { input: 1, output: 1 },
        model: { provider: "fake", model: "stub" },
      };
    },
    async structured(req: { attribution: { purpose: string } }) {
      const v = pick(req.attribution.purpose);
      return {
        value: typeof v === "function" ? v() : JSON.parse(String(v)),
        usage: { input: 1, output: 1 },
        model: { provider: "fake", model: "stub" },
      };
    },
  } as unknown as LLMClient;
}

const HEAD = (names: string[]) => names.map((h) => `## ${h}\ncontent ${h}`).join("\n");
const PRD_OK = `# PRD\n${HEAD(["Problem", "Users", "Goals", "Requirements", "Non-goals", "Success metrics"])}\n### REQ-001\nREQ-001: place order\nAcceptance criteria:\n- ok`;
const TA_OK = `# TA\n${HEAD(["Architecture", "Components", "Database schema", "APIs", "Data flows", "Infrastructure", "Risks", "Requirement mapping"])}\nREQ-001 | api\nCREATE TABLE orders\nGET /orders`;
const DESIGN_OK = `# DESIGN\n${HEAD(["ER diagram", "Flows", "Sequences", "Screens", "Requirement mapping"])}\nREQ-001 | Home\norders\nGET /orders`;

test("teamFormingRunner: proposes once, waits for approval, then advances (DESIGN §6.5)", async () => {
  const { rt } = project();
  const llm = stubLLM({ complexity_score: () => ({ layers: ["ui", "api", "db"], integrations: ["stripe"] }) });
  const runner = teamFormingRunner({ llm });
  const out = await runner.run({ rt, signal: new AbortController().signal });
  expect(out.next).toBeUndefined();
  expect(out.detail).toContain("awaiting SME approval");
  const stored = readProjectInput<{
    roster: { seats: { id: string; role: string; displayName: string }[] };
    approved: boolean;
  }>(rt, "team_proposal", { roster: { seats: [] }, approved: false });
  expect(stored.approved).toBe(false);
  expect(stored.roster.seats.map((s) => s.role)).toContain("scrum_master");
  expect(rt.repos.agents.get(stored.roster.seats[0]!.id)).toBeTruthy();
  expect(rt.repos.agents.require(stored.roster.seats[0]!.id).display_name).toBe(stored.roster.seats[0]!.displayName);
  // Same run again must not re-propose or move.
  const again = await runner.run({ rt, signal: new AbortController().signal });
  expect(again.next).toBeUndefined();
  // Approve → advance to kickoff.
  writeProjectInput(rt, "team_proposal", { ...stored, approved: true });
  const next = await runner.run({ rt, signal: new AbortController().signal });
  expect(next.next).toBe("kickoff");
});

test("kickoffRunner: full debate → ruling → ADR files + events + kickoff_ruling input", async () => {
  const { rt } = project();
  const llm = stubLLM({
    ack: "Position: understood — risk: scale file:src/a.ts",
    proposal: "Use postgres. file:src/db.ts",
    critique: "Position: postgres file:src/db.ts",
    cluster: () => ({
      questions: [{ id: "q1", question: "DB?", options: ["postgres", "sqlite"], proposed_by: ["dev"] }],
      agreed: ["monorepo"],
    }),
    ruling: () => ({
      decisions: [{ question_id: "q1", decision: "postgres", rationale: "repo uses it", confidence: 0.9, dissent: [] }],
      summary: "boring wins",
    }),
    docs_PRD: () => PRD_OK,
  });
  // Seed an approved roster so the kickoff runner has participants (as teamForming + approval would).
  seedTeam(rt, [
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
      id: "arch-01",
      role: "architect",
      profile: "architect",
      displayName: "Arch",
      modelProfile: "architect",
      lane: "backend",
      skills: [],
    },
  ]);
  const ac = new AbortController();
  const out = await kickoffRunner({ llm }).run({ rt, signal: ac.signal });
  expect(out.next).toBe("docs_draft");
  const thread = rt.repos.a2aTasks.get("mtg-kickoff");
  expect(thread).toBeTruthy();
  const turns = JSON.parse(thread!.messages_json);
  expect(turns.some((t: { key: string }) => t.key === "2/cluster/sm-01")).toBe(true);
  expect(turns.some((t: { speaker: string }) => t.speaker === "judge")).toBe(true);
  const { existsSync, readdirSync } = await import("node:fs");
  const adrDir = join(rt.project.repo_path, ".team-memory", "decisions");
  expect(existsSync(adrDir)).toBe(true);
  expect(readdirSync(adrDir).some((f) => f.includes("db"))).toBe(true);
  const logTypes = rt.log.after(rt.id, 0).map((e) => e.type);
  expect(logTypes.filter((t) => t === "meeting.turn").length).toBeGreaterThanOrEqual(turns.length - 2);
  expect(logTypes).toContain("meeting.started");
  expect(logTypes).toContain("meeting.decision");
  expect(logTypes).toContain("meeting.ended");
  const ruling = JSON.parse(
    rt.store.get<{ value_json: string }>("SELECT value_json FROM project_inputs WHERE key='kickoff_ruling'")!
      .value_json,
  );
  expect(ruling.decisions).toEqual([{ question: "q1", decision: "postgres", confidence: 0.9 }]);
});

test("kickoffRunner: low-confidence ruling waits on a debate_deadlock approval", async () => {
  const { rt } = project();
  const llm = stubLLM({
    ack: "Position: understood file:x",
    proposal: "maybe postgres file:src/db.ts",
    critique: "Position: postgres file:src/db.ts",
    cluster: () => ({
      questions: [{ id: "q1", question: "DB?", options: ["postgres", "sqlite"], proposed_by: [] }],
      agreed: [],
    }),
    ruling: () => ({
      decisions: [{ question_id: "q1", decision: "hmm", rationale: "unclear", confidence: 0.1, dissent: [] }],
      summary: "s",
    }),
  });
  seedTeam(rt, [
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
      id: "dev-01",
      role: "developer",
      profile: "dev",
      displayName: "Dev",
      modelProfile: "dev",
      lane: "backend",
      skills: [],
    },
  ]);
  const ac = new AbortController();
  const run = kickoffRunner({ llm }).run({ rt, signal: ac.signal });
  // The runner is now parked on the deadlock approval; answer it.
  let row = undefined as ReturnType<typeof rt.repos.approvals.where>[number] | undefined;
  for (let i = 0; i < 100 && !row; i++) {
    await Bun.sleep(20);
    row = rt.repos.approvals.where({ project_id: rt.id, kind: "debate_deadlock" })[0];
  }
  expect(row).toBeTruthy();
  resolveApproval(rt, row!.id, { status: "answered", response: { option: "sqlite" } });
  const out = await run;
  expect(out.next).toBe("docs_draft");
  expect(rt.repos.approvals.require(row!.id).status).toBe("answered");
  const { readdirSync } = await import("node:fs");
  const adr = readdirSync(join(rt.project.repo_path, ".team-memory", "decisions"))[0]!;
  const { readFileSync } = await import("node:fs");
  expect(readFileSync(join(rt.project.repo_path, ".team-memory", "decisions", adr), "utf8")).toContain("sme_input");
});

test("docsDraftRunner: writes the three docs + registers rows, then smeReview gates approval", async () => {
  const { rt } = project();
  const llm = stubLLM({ "doc-prd": () => PRD_OK, "doc-ta": () => TA_OK, "doc-design": () => DESIGN_OK });
  const out = await docsDraftRunner({ llm }).run({ rt, signal: new AbortController().signal });
  expect(out.next).toBe("sme_review");
  for (const k of ["prd", "technical_approach", "design"] as const) {
    const rows = rt.repos.documents.where({ project_id: rt.id, kind: k });
    expect(rows.length).toBeGreaterThanOrEqual(1);
  }
  // sme_review waits while nothing is approved…
  const waiting = await smeReviewRunner().run({ rt, signal: new AbortController().signal });
  expect(waiting.next).toBeUndefined();
  // …revisits docs_draft when the SME leaves an open comment…
  const rv = loadReview(rt);
  rv.comment("PRD.md", "Goals", "quantify");
  saveReview(rt, rv);
  const back = await smeReviewRunner().run({ rt, signal: new AbortController().signal });
  expect(back.next).toBe("docs_draft");
  // …and advances once comments are answered and every doc is approved.
  const rv2 = loadReview(rt);
  for (const c of rv2.openRequests()) rv2.resolve(c.id);
  saveReview(rt, rv2);
  const fs = docsFs(rt);
  for (const f of ["PRD.md", "TECHNICAL_APPROACH.md", "DESIGN.md"]) putDoc(fs, f, "approved body");
  const { approveDoc } = await import("@agileforge/docs");
  for (const f of ["PRD.md", "TECHNICAL_APPROACH.md", "DESIGN.md"]) approveDoc(fs, f);
  const go = await smeReviewRunner().run({ rt, signal: new AbortController().signal });
  expect(go.next).toBe("sprint_planning");
});

test("docsDraftRunner: a revision pass keeps an SME-approved doc and rewrites only the others", async () => {
  const { rt } = project();
  const calls: string[] = [];
  const llm = stubLLM({
    "doc-prd": () => (calls.push("prd"), PRD_OK),
    "doc-ta": () => (calls.push("ta"), TA_OK),
    "doc-design": () => (calls.push("design"), DESIGN_OK),
  });
  await docsDraftRunner({ llm }).run({ rt, signal: new AbortController().signal });
  const fs = docsFs(rt);
  const { approveDoc } = await import("@agileforge/docs");
  approveDoc(fs, "DESIGN.md");
  const approved = getDoc(fs, "DESIGN.md");
  const rv = loadReview(rt);
  rv.comment("PRD.md", "Goals", "quantify");
  saveReview(rt, rv);
  calls.length = 0;
  const out = await docsDraftRunner({ llm }).run({ rt, signal: new AbortController().signal });
  expect(out.next).toBe("sme_review");
  expect(calls).not.toContain("design");
  expect(getDoc(fs, "DESIGN.md")).toBe(approved);
  expect(loadReview(rt).openRequests()).toEqual([]);
});

test("driver: a nudge during a run is not lost — the runner runs once more (P10-15)", async () => {
  const { LifecycleDriver, ProjectHub } = await import("../src/index.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const rt = new ProjectHub(mkdtempSync(join(tmpdir(), "af-drv-"))).create({
    name: "a",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  let runs = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const d = new LifecycleDriver().register({
    phase: rt.project.phase,
    run: async () => {
      runs++;
      if (runs === 1) await gate;
      return { detail: "waiting" };
    },
  });
  const first = d.advance(rt);
  void d.advance(rt); // nudged mid-run
  release();
  await first;
  await Bun.sleep(150);
  expect(runs).toBe(2);
});

test("driver: a runner that nudges itself every run cannot starve the event loop", async () => {
  const { LifecycleDriver, ProjectHub } = await import("../src/index.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const rt = new ProjectHub(mkdtempSync(join(tmpdir(), "af-drv2-"))).create({
    name: "a",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  let runs = 0;
  const d: InstanceType<typeof LifecycleDriver> = new LifecycleDriver().register({
    phase: rt.project.phase,
    run: async () => {
      runs++;
      if (runs < 1000) void d.advance(rt); // self-nudge from inside the run
      return { detail: "tick" };
    },
  });
  const ac = new AbortController();
  void d.advance(rt, ac.signal);
  let timerFired = false;
  setTimeout(() => {
    timerFired = true;
  }, 10);
  await Bun.sleep(300);
  ac.abort();
  expect(timerFired).toBe(true); // timers still run
  expect(runs).toBeLessThan(20); // paced by the re-run delay, not a hot loop
});
