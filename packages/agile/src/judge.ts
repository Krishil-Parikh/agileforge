// Judge step (TA §15.1; plan P8-11): after the critique rounds the chair hands the full transcript to a judge
// running a different model family (profiles/judge.md → Gemini `judge` profile; debaters stay on Ollama — the
// host does the routing, `agile` never imports llm). The judge rules per question with confidence + dissent;
// low-confidence questions become `meeting.deadlock` events, which the orchestrator turns into `debate_deadlock`
// approvals. The SME's pick is recorded back as a turn so every later prompt sees it.
import { z } from "zod";
import { type DebateResult, type KickoffInput, resolveStance } from "./debate.ts";
import type { Meeting, Participant, Turn } from "./meeting.ts";

export const MIN_CONFIDENCE = 0.6;

export const RulingSchema = z.object({
  decisions: z.array(
    z.object({
      question_id: z.string(),
      decision: z.string(),
      rationale: z.string(),
      confidence: z.number().min(0).max(1),
      dissent: z.array(z.object({ who: z.string(), argument: z.string() })).default([]),
    }),
  ),
  summary: z.string().default(""),
});
export type Ruling = z.infer<typeof RulingSchema>;

export interface JudgedDecision {
  questionId: string;
  decision: string;
  custom: boolean;
  rationale: string;
  confidence: number;
  dissent: { who: string; argument: string }[];
  /** Who actually made the call when the judge could not. */
  by?: "judge" | "sme";
}

export interface JudgeOutcome {
  ruling: JudgedDecision[];
  summary: string;
  /** Questions the judge could not settle (confidence below the floor) — awaiting SME picks. */
  deadlocked: { questionId: string; question: string; options: string[] }[];
}

function nextRound(m: Meeting): number {
  return Math.max(0, ...m.turns.map((t) => t.round)) + 1;
}

/** Suffix match because the round part is only fixed at record time; a replay must find the same ruling. */
function cachedRuling(m: Meeting, judge: Participant): Turn | undefined {
  return m.turns.find((t) => t.key.endsWith(`/ruling/${judge.id}`));
}

function judgeTranscript(m: Meeting, debate: DebateResult, judge: Participant): string {
  const qtext = debate.questions
    .map((q) => `## ${q.id}: ${q.question}\noptions: ${q.options.map((o, i) => `${i + 1}. ${o}`).join(" | ")}`)
    .join("\n");
  const weak = debate.evidenceless.length
    ? `\nUncited proposers (ignore their claims without evidence): ${debate.evidenceless.join(", ")}`
    : "";
  const agreed = debate.agreed.length ? `\nAlready agreed (do not relitigate): ${debate.agreed.join("; ")}` : "";
  return `${qtext}${agreed}${weak}\n\n# Full transcript\n${debate.transcript()}\n\n(You are ${judge.displayName}; you did not take part.)`;
}

/** Runs the judge over a finished debate. The raw ruling is cached as a turn, so resume never re-pays the call. */
export async function runJudge(
  m: Meeting,
  judge: Participant,
  input: KickoffInput,
  debate: DebateResult,
  o: { minConfidence?: number } = {},
): Promise<JudgeOutcome> {
  const floor = o.minConfidence ?? MIN_CONFIDENCE;
  m.start();
  let raw: Ruling;
  const cached = cachedRuling(m, judge);
  if (cached) {
    raw = RulingSchema.parse(JSON.parse(cached.text));
  } else {
    const key = `${nextRound(m)}/ruling/${judge.id}`;
    raw = await m.host.structured(
      judge,
      {
        prompt: input.render("kickoff-judge", {
          "project.name": input.projectName,
          constraints: input.constraints,
          transcript: judgeTranscript(m, debate, judge),
          min_confidence: String(floor),
        }),
        purpose: "ruling",
      },
      RulingSchema,
    );
    m.add({
      key,
      round: Number(key.split("/")[0]),
      speaker: judge.id,
      text: JSON.stringify(raw),
      evidence: [],
      ts: Date.now(),
    });
  }

  const ruling: JudgedDecision[] = [];
  const deadlocked: JudgeOutcome["deadlocked"] = [];
  for (const d of raw.decisions) {
    const q = debate.questions.find((x) => x.id === d.question_id);
    if (!q) continue;
    const matched = resolveStance(d.decision, q.options);
    const decision: JudgedDecision = matched
      ? { ...d, questionId: q.id, decision: matched, custom: false }
      : { ...d, questionId: q.id, decision: d.decision, custom: true };
    ruling.push(decision);
    m.decision(q.id, decision.decision, decision.confidence, decision.rationale);
    if (decision.confidence < floor) {
      deadlocked.push({ questionId: q.id, question: q.question, options: q.options });
      m.deadlock(q.id, [...q.options, "custom"]);
    }
  }
  return { ruling, summary: raw.summary, deadlocked };
}

/** SME picks for deadlocked questions: recorded as turns + decisions so the ADR writer and docs see them. */
export function applyDeadlockPicks(m: Meeting, picks: Record<string, string>, debate: DebateResult): JudgedDecision[] {
  const out: JudgedDecision[] = [];
  m.start();
  for (const [questionId, pick] of Object.entries(picks)) {
    const q = debate.questions.find((x) => x.id === questionId);
    if (!q) throw new Error(`unknown question: ${questionId}`);
    const matched = resolveStance(pick, q.options);
    const d: JudgedDecision = {
      questionId,
      decision: matched ?? pick,
      custom: !matched,
      rationale: "SME resolved the deadlock.",
      confidence: 1,
      dissent: [],
      by: "sme",
    };
    const already = m.turns.some((t) => t.key.endsWith(`/sme-decision/${questionId}`));
    if (!already) {
      const round = nextRound(m);
      m.add({
        key: `${round}/sme-decision/${questionId}`,
        round,
        speaker: "sme",
        text: `Position: ${d.decision}\nThe SME resolved this deadlock. doc:kickoff`,
        stance: d.decision.split(" ")[0],
        evidence: ["doc:kickoff"],
        ts: Date.now(),
      });
      m.decision(questionId, d.decision, 1, d.rationale);
    }
    out.push(d);
  }
  return out;
}
