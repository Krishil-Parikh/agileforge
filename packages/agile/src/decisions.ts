// ADR writer for the kickoff debate (TA §15.1 "write decisions/ notes", §13 vault layout; plan P8-12).
// One ADR-style file per judge ruling (and per SME deadlock pick), YAML frontmatter per TA §13.3. File I/O and
// checkpointing are injected (`DecisionSink`) — `agile` may not import store/checkpoints (TA §6.3); the
// orchestrator wires the sink to @agileforge/checkpoints and the team-memory vault.

import type { DebateResult, OpenQuestion } from "./debate.ts";
import type { JudgedDecision } from "./judge.ts";

export const CHECKPOINT_POST_KICKOFF = "post_kickoff_debate";

export interface DecisionSink {
  write(path: string, content: string): void;
  checkpoint(kind: string, payload: Record<string, unknown>): void;
}

export interface AdrInput {
  projectName: string;
  meetingId: string;
  /** ISO date/time stamp used for `valid_from` and file ids. */
  now: string;
  /** First number for `dec-NNNN` ids (the vault may already hold notes from earlier ceremonies). */
  startId?: number;
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

const yamlSafe = (s: string): string => JSON.stringify(s.replace(/\s+/g, " ").trim());

export function renderAdr(
  n: number,
  q: OpenQuestion,
  d: JudgedDecision,
  debate: DebateResult,
  input: AdrInput,
): string {
  const id = `dec-${String((input.startId ?? 1) + n).padStart(4, "0")}`;
  const provenance = d.by === "sme" ? "sme_input" : "debate_judge";
  const positions = debate.positions.get(q.id);
  const lines: string[] = [
    "---",
    `id: ${id}`,
    "type: decision",
    "status: active",
    `valid_from: ${yamlSafe(input.now)}`,
    "valid_to: null",
    "superseded_by: null",
    `provenance: ${provenance}`,
    `links: ["[[hot]]", "meetings:${yamlSafe(input.meetingId)}"]`,
    "---",
    "",
    `# ${id}: ${q.question}`,
    "",
    `**Decided:** ${d.decision}${d.custom ? " (custom)" : ""} · confidence ${d.confidence.toFixed(2)} · project ${yamlSafe(input.projectName)} (${input.meetingId})`,
    "",
    "## Options considered",
    ...q.options.map((o) => `- ${o}${q.proposed_by.length ? ` (raised by ${q.proposed_by.join(", ")})` : ""}`),
    "",
    "## Decision",
    d.rationale,
    "",
    "## Dissent",
    ...(d.dissent.length ? d.dissent.map((x) => `- ${x.who}: ${x.argument}`) : ["- none recorded"]),
    "",
    "## Positions on record",
    ...(positions && positions.size
      ? [...positions.values()].map(
          (t) => `- ${t.speaker}: ${t.stance ?? "no stance"} — evidence: ${t.evidence.join(", ") || "(none)"}`,
        )
      : ["- (converged before critique)"]),
    "",
  ];
  return lines.join("\n");
}

/** Writes one ADR per ruling under `.team-memory/decisions/` and records the post_kickoff_debate checkpoint. */
export function writeKickoffDecisions(
  sink: DecisionSink,
  debate: DebateResult,
  rulings: JudgedDecision[],
  input: AdrInput,
): string[] {
  const paths: string[] = [];
  rulings.forEach((d, n) => {
    const q = debate.questions.find((x) => x.id === d.questionId);
    if (!q) return;
    const path = `.team-memory/decisions/${String((input.startId ?? 1) + n).padStart(4, "0")}-${slug(q.question)}.md`;
    sink.write(path, renderAdr(n, q, d, debate, input));
    paths.push(path);
  });
  sink.checkpoint(CHECKPOINT_POST_KICKOFF, {
    meetingId: input.meetingId,
    projectName: input.projectName,
    decisions: rulings.map((d) => ({ question: d.questionId, decision: d.decision, confidence: d.confidence })),
    agreed: debate.agreed,
    adrPaths: paths,
  });
  return paths;
}
