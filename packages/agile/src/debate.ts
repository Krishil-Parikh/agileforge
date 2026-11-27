// Kickoff debate (TA §15.1; plan P8-10) on top of the generic meeting engine. Fixed structure:
// round 0 brief + acks, round 1 independent proposals (no peeking, evidence required with one nudge),
// chair clusters the disagreements into ≤7 open questions, rounds 2+ critique per open question until
// positions converge or the round budget (≤3) runs out. The judge step (P8-11) consumes DebateResult.
//
// Prompt templates are injected as `render` (the orchestrator wires @agileforge/agents' ceremony() in);
// `agile` must not import `agents` (TA §6.3), so this file never touches the prompts directory itself.
import { z } from "zod";
import type { Meeting, Participant, Turn } from "./meeting.ts";

export const MAX_QUESTIONS = 7;
export const MAX_CRITIQUE_ROUNDS = 3;

export interface KickoffInput {
  projectName: string;
  problem: string;
  constraints: string;
  ingestSummary: string;
  memoryPack: string;
  roster: string;
  render: (name: string, vars: Record<string, string>) => string;
  maxQuestions?: number;
  maxCritiqueRounds?: number;
}

export const QuestionSchema = z.object({
  id: z.string(),
  question: z.string(),
  options: z.array(z.string()).min(1),
  proposed_by: z.array(z.string()).default([]),
});

export const ClusterSchema = z.object({
  questions: z.array(QuestionSchema),
  agreed: z.array(z.string()).default([]),
});
export type OpenQuestion = z.infer<typeof QuestionSchema>;

export interface DebateResult {
  agreed: string[];
  questions: OpenQuestion[];
  /** question id → debater id → their latest position turn. */
  positions: Map<string, Map<string, Turn>>;
  /** question id → the option everyone converged on, or null if still split. */
  convergence: Map<string, string | null>;
  /** debater ids whose proposal had no evidence citation even after the nudge. */
  evidenceless: string[];
  /** full transcript in round order (what the judge will see). */
  transcript: () => string;
}

/**
 * A stance → one of the question's options: 1-based index, exact, the one option the stance phrase names (longest
 * wins), or the one option containing a short stance token. Anything else is unresolved (never a guess).
 */
export function resolveStance(stance: string | undefined, options: string[]): string | null {
  if (!stance) return null;
  const s = stance.toLowerCase().trim();
  const idx = Number(s);
  if (Number.isInteger(idx) && idx >= 1 && idx <= options.length) return options[idx - 1]!;
  const exact = options.find((o) => o.toLowerCase() === s);
  if (exact) return exact;
  const named = options.filter((o) => s.includes(o.toLowerCase())).sort((a, b) => b.length - a.length);
  // "Postgres + pgvector" also names "postgres": the longest wins when it contains every other named option.
  if (named.length && named.every((o) => named[0]!.toLowerCase().includes(o.toLowerCase()))) return named[0]!;
  if (s.length < 3) return null;
  // whole words only: "the" must not match "theme-free"
  const word = new RegExp(`(^|[^a-z0-9])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`);
  const within = options.filter((o) => word.test(o.toLowerCase()));
  return within.length === 1 ? within[0]! : null;
}

function numberedList(items: string[]): string {
  return items.map((x, i) => `${i + 1}. ${x}`).join("\n");
}

export async function runKickoffDebate(m: Meeting, input: KickoffInput): Promise<DebateResult> {
  const debaters = m.spec.participants;
  const maxQ = Math.min(input.maxQuestions ?? MAX_QUESTIONS, MAX_QUESTIONS);
  const maxRounds = Math.min(input.maxCritiqueRounds ?? MAX_CRITIQUE_ROUNDS, MAX_CRITIQUE_ROUNDS);
  const evidenceless: string[] = [];

  const briefVars = (p: Participant): Record<string, string> => ({
    "project.name": input.projectName,
    "agent.display_name": p.displayName,
    "agent.role": p.role,
    problem: input.problem,
    constraints: input.constraints,
    ingest_summary: input.ingestSummary,
    memory_pack: input.memoryPack,
    roster: input.roster,
  });
  const brief = (p: Participant): string => input.render("kickoff-brief", briefVars(p));

  m.start();
  // Round 0 — the chair tables the brief once (visible in the Meeting Room), then every debater acks.
  const briefText = brief(debaters[0] ?? m.spec.chair);
  if (!m.turns.some((t) => t.key === `0/brief/${m.spec.chair.id}`))
    m.add({
      key: `0/brief/${m.spec.chair.id}`,
      round: 0,
      speaker: m.spec.chair.id,
      text: `## Kickoff brief — ${input.projectName}\n${briefText}`,
      evidence: [],
      ts: Date.now(),
    });
  await m.round(debaters, {
    round: 0,
    question: "brief",
    purpose: "ack",
    independent: true,
    maxOutputTokens: 120,
    prompt: (p) =>
      `${brief(p)}\n\nAcknowledge in one line: Position: understood — plus the single biggest risk you see for this build.`,
  });

  // Round 1 — independent proposals. No prompt sees another debater's answer of this round.
  const proposals = await m.round(debaters, {
    round: 1,
    purpose: "proposal",
    independent: true,
    prompt: (p) =>
      `${brief(p)}\n\n${input.render("kickoff-proposal", { "agent.role": p.role, "agent.lane": p.lane ?? "" })}`,
  });

  // Evidence rule: one nudge per uncited proposal; still-empty is recorded and the judge will discard it.
  const finalProposals = new Map<string, string>();
  for (const t of proposals) {
    let best = t;
    if (!best.evidence.length) {
      const p = m.participant(t.speaker);
      const nudge = await m.turn(
        p,
        evidenceNudge(
          brief(p),
          `Your proposal was:
${best.text}`,
          `${unverifiedNote(best)}It cited no evidence. Restate your three strongest claims, each anchored to ` +
            "file:/graph:/dataset:/constraint:/doc:/memory:. No citation, no line.",
        ),
        {
          round: 1,
          question: "evidence",
          purpose: "proposal-evidence",
        },
      );
      if (nudge.evidence.length) best = nudge;
    }
    if (!best.evidence.length) evidenceless.push(t.speaker);
    finalProposals.set(t.speaker, best.text);
  }
  m.drainInterjections(1);

  // Chair clusters the proposals into ≤7 open questions. The raw cluster JSON is recorded as a chair turn, so a
  // resume replays the same questions instead of paying for (and changing) a second clustering call.
  const clusterKey = `2/cluster/${m.spec.chair.id}`;
  const cached = m.turns.find((t) => t.key === clusterKey);
  let cluster: z.infer<typeof ClusterSchema>;
  if (cached) {
    cluster = ClusterSchema.parse(JSON.parse(cached.text));
  } else {
    const proposalText = numberedList(
      debaters.map((p) => `${p.displayName}: ${finalProposals.get(p.id) ?? "(no proposal)"}`),
    );
    cluster = await m.host.structured(
      m.spec.chair,
      {
        prompt: input.render("kickoff-cluster", { proposals: proposalText, max_questions: String(maxQ) }),
        purpose: "cluster",
      },
      ClusterSchema,
    );
    m.add({
      key: clusterKey,
      round: 2,
      speaker: m.spec.chair.id,
      text: JSON.stringify(cluster),
      evidence: [],
      ts: Date.now(),
    });
  }
  const questions = cluster.questions.slice(0, maxQ);
  m.add({
    key: `2/agenda/${m.spec.chair.id}`,
    round: 2,
    speaker: m.spec.chair.id,
    text: questions.length
      ? `Open questions:\n${numberedList(questions.map((q) => `${q.id}: ${q.question} [${q.options.join(" | ")}]`))}`
      : `No open questions — proposals agree. Agreed: ${cluster.agreed.join("; ") || "—"}`,
    evidence: [],
    ts: Date.now(),
  });

  // Rounds 2+ — critique each still-open question; a question drops out once every debater converges.
  const positions = new Map<string, Map<string, Turn>>();
  for (const q of questions) positions.set(q.id, new Map());
  const convergence = new Map<string, string | null>();
  for (const q of questions) convergence.set(q.id, null);
  let round = 2;
  let open = questions;
  while (open.length && round <= 1 + maxRounds) {
    for (const q of open) {
      const prior = [...(positions.get(q.id)?.values() ?? [])];
      const turns = await m.round(debaters, {
        round,
        question: q.id,
        purpose: "critique",
        prompt: (p, earlier) =>
          input.render("kickoff-critique", {
            round: String(round),
            question_id: q.id,
            question: q.question,
            options: numberedList(q.options),
            positions: m.render([...prior, ...earlier]) || "(none yet)",
          }),
      });
      const byId = positions.get(q.id)!;
      for (const t of turns) {
        let pos = t;
        if (!t.evidence.length) {
          const nudge = await m.turn(
            m.participant(t.speaker),
            evidenceNudge(
              brief(m.participant(t.speaker)),
              `Question ${q.id}: ${q.question}
Options:
${numberedList(q.options)}

Your position was:
${t.text}`,
              `${unverifiedNote(t)}It cited no evidence. Give the one strongest evidence-backed reason for that ` +
                "same position (file:/graph:/dataset:/constraint:/doc:/memory:). Keep your position; do not change topic.",
            ),
            {
              round,
              question: `${q.id}/evidence`,
              purpose: "critique-evidence",
            },
          );
          if (nudge.evidence.length)
            pos = { ...t, text: `${t.text}\n\nEvidence addendum: ${nudge.text}`, evidence: nudge.evidence };
        }
        byId.set(t.speaker, pos);
      }
    }
    m.drainInterjections(round);
    open = open.filter((q) => {
      const last = [...(positions.get(q.id)?.values() ?? [])].map((t) => resolveStance(t.stance, q.options));
      const settled = last.length === debaters.length && last.every((x) => x !== null && x === last[0]);
      if (settled) convergence.set(q.id, last[0]!);
      return !settled;
    });
    round++;
  }
  return { agreed: cluster.agreed, questions, positions, convergence, evidenceless, transcript: () => m.render() };
}

/**
 * A nudge is a fresh LLM call: without the brief, the question and the speaker's own answer the model invents a topic
 * (live run: "migrate the legacy batch ingestion to the event-driven pipeline" in an empty book-tracker repo).
 */
function evidenceNudge(briefText: string, context: string, ask: string): string {
  return (
    `${briefText}

${context}

${ask} Cite only sources that exist in the brief above or the project; for ` +
    "a requirement from the brief use constraint:<short name>."
  );
}

/** Tell a debater which of its citations did not resolve, so the nudge corrects invented sources. */
function unverifiedNote(t: { unverified?: string[] }): string {
  return t.unverified?.length
    ? `These citations do not exist in this project: ${t.unverified.join(", ")}. Cite only what the brief and the project actually contain. `
    : "";
}
