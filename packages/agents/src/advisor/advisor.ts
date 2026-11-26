// The advisor (TA §20.1; plan P11-05): an on-demand consultation with the stronger `advisor` profile. It ADVISES
// only — it gets a scoped evidence pack and returns structured advice; it has no tools at all, so it cannot write.
// v1 has one generic advisor with a mode fragment per topic. Repeat calls without new evidence are refused (the
// evidence fingerprint is the budget key), and the per-sprint call / USD budget is enforced by the daemon (`admit`).
// Delivery borrows oh-my-pi's framing: advice reaches the agent as `<advisory>` blocks to weigh, not obey, and the
// emission guard (adapted from oh-my-pi) drops empty, content-free and duplicate items first.
import { createHash } from "node:crypto";
import { z } from "zod";
import { AdvisorEmissionGuard, normalizeAdvisorNote } from "./emission-guard.ts";

export const ADVISOR_TOPICS = ["debugging", "architecture", "security", "performance"] as const;
export type AdvisorTopic = (typeof ADVISOR_TOPICS)[number];

/** TA §20.1 `AdvisorAdvice`, as a schema for structured output. */
export const AdvisorAdviceSchema = z.object({
  diagnosis: z.string().min(3),
  rootCauseHypotheses: z
    .array(
      z.object({
        hypothesis: z.string(),
        evidence: z.array(z.string()),
        confidence: z.enum(["low", "medium", "high"]),
      }),
    )
    .max(5),
  recommendedSteps: z.array(z.string()).max(10),
  risks: z.array(z.string()).max(10),
  validation: z.array(z.string()).max(10),
});
export type AdvisorAdvice = z.infer<typeof AdvisorAdviceSchema>;

const MODE: Record<AdvisorTopic, string> = {
  debugging:
    "Mode: debugging advisor. Find the most likely root cause from the evidence (errors, failing tests, recent diffs). " +
    "Rank hypotheses by evidence; each must cite what in the pack supports it. Prefer the smallest experiment that " +
    "separates the top two hypotheses.",
  architecture:
    "Mode: architecture advisor. Judge the design question against the TA and the code graph: coupling, boundaries, " +
    "data ownership, contracts. Recommend the option that keeps module boundaries and contracts intact.",
  security:
    "Mode: security advisor. Look for injection, auth/authz gaps, secret handling, unsafe deserialisation, path and " +
    "command construction. Every risk names the exact place and the input that reaches it.",
  performance:
    "Mode: performance advisor. Identify the hot path and its complexity from the evidence; recommend a measurement " +
    "first, then the change with the largest expected effect. No speculative micro-optimisations.",
};

export interface EvidenceItem {
  kind: "error" | "test" | "diff" | "file" | "log" | "note" | "graph";
  ref: string;
  text: string;
}

export interface EvidencePack {
  question: string;
  taskId?: string;
  /** Scoped: only what bears on the question, each item capped. */
  items: EvidenceItem[];
}

export const PACK_ITEM_CHARS = 4000;
export const PACK_MAX_ITEMS = 24;

/** Trim the pack to its scope (caps per item and in total) — the advisor never sees the whole repo. */
export function scopePack(p: EvidencePack): EvidencePack {
  return {
    question: p.question.slice(0, 2000),
    ...(p.taskId ? { taskId: p.taskId } : {}),
    items: p.items.slice(0, PACK_MAX_ITEMS).map((i) => ({ ...i, text: i.text.slice(0, PACK_ITEM_CHARS) })),
  };
}

/**
 * Fingerprint of the evidence (not the wording of the question): asking again with nothing new hashes the same and
 * is refused (TA §20.1 "Repeat calls without new evidence are refused").
 */
export function evidenceFingerprint(topic: AdvisorTopic, p: EvidencePack): string {
  const h = createHash("sha256");
  h.update(topic);
  for (const i of [...p.items].sort((a, b) => `${a.kind}:${a.ref}`.localeCompare(`${b.kind}:${b.ref}`)))
    h.update(`\u0000${i.kind}\u0000${i.ref}\u0000${normalizeAdvisorNote(i.text)}`);
  return h.digest("hex").slice(0, 24);
}

export function advisorPrompt(topic: AdvisorTopic, p: EvidencePack): string {
  const items = p.items.map((i, n) => `[${n + 1}] ${i.kind} ${i.ref}\n"""\n${i.text}\n"""`).join("\n");
  return [
    MODE[topic],
    "You only advise: you cannot run tools or change anything. Base every claim on the evidence below and cite items",
    "by their [n] or ref. If the evidence cannot answer the question, say what evidence is missing in recommendedSteps.",
    "",
    `Question${p.taskId ? ` (task ${p.taskId})` : ""}: ${p.question}`,
    "",
    "Evidence:",
    items || "(none)",
  ].join("\n");
}

/** Drops empty / content-free / duplicate list items (oh-my-pi's emission guard) so the agent gets signal only. */
export function cleanAdvice(a: AdvisorAdvice): AdvisorAdvice {
  const guard = new AdvisorEmissionGuard();
  // rank 3 (blocker) is exempt from the per-update budget: only the empty / noise / duplicate filters apply.
  const keep = (xs: string[]) => xs.filter((x) => guard.admit(x, { rank: 3, pending: false }).accepted);
  return {
    diagnosis: a.diagnosis.trim(),
    rootCauseHypotheses: a.rootCauseHypotheses.filter((h) => normalizeAdvisorNote(h.hypothesis).length > 0),
    recommendedSteps: keep(a.recommendedSteps),
    risks: keep(a.risks),
    validation: keep(a.validation),
  };
}

/** Agent-facing rendering, oh-my-pi style: advice to weigh, not orders. */
export function renderAdvisory(topic: AdvisorTopic, a: AdvisorAdvice): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = [`Diagnosis: ${a.diagnosis}`];
  if (a.rootCauseHypotheses.length)
    lines.push(
      "Hypotheses:",
      ...a.rootCauseHypotheses.map(
        (h) => `- (${h.confidence}) ${h.hypothesis} [evidence: ${h.evidence.join(", ") || "—"}]`,
      ),
    );
  if (a.recommendedSteps.length)
    lines.push("Recommended steps:", ...a.recommendedSteps.map((s, i) => `${i + 1}. ${s}`));
  if (a.risks.length) lines.push("Risks:", ...a.risks.map((r) => `- ${r}`));
  if (a.validation.length) lines.push("How to know it worked:", ...a.validation.map((v) => `- ${v}`));
  return `<advisory topic="${topic}" guidance="weigh, don't blindly obey">\n${esc(lines.join("\n"))}\n</advisory>`;
}
