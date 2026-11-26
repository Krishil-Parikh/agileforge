// Utility helper (plan P11-10; TA §20.2 "optional utility model for summaries"): short-lived judgement calls on the
// cheap `utility` profile — failure classification and summaries — used by the runner, integrator and supervisor.
// Each call is one structured request (no tools, no session), with a deterministic fallback so the caller never
// blocks on, or fails because of, a missing model.
import type { LLMClient } from "@agileforge/llm";
import { z } from "zod";

export const FAILURE_KINDS = [
  "test_failure",
  "build_error",
  "type_error",
  "env_missing",
  "timeout",
  "flaky",
  "unknown",
] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];

const Classification = z.object({
  kind: z.enum(FAILURE_KINDS),
  summary: z.string().min(3).max(300),
  retryable: z.boolean(),
});
export type FailureClassification = z.infer<typeof Classification>;

/** Rule-based classification (also the fallback when the utility model is unavailable). */
export function classifyFailureByRules(output: string): FailureClassification {
  const o = output.slice(-6000);
  const first = (re: RegExp) =>
    o
      .split(/\r?\n/)
      .find((l) => re.test(l))
      ?.trim()
      .slice(0, 240);
  if (
    /command not found|is not recognized as an internal|ModuleNotFoundError|Cannot find module|No module named|ENOENT.*(spawn|exec)/i.test(
      o,
    )
  )
    return {
      kind: "env_missing",
      summary:
        first(/not found|not recognized|ModuleNotFoundError|Cannot find module|No module named|ENOENT/i) ??
        "a tool or module is missing",
      retryable: false,
    };
  if (/timed out|timeout|ETIMEDOUT|deadline exceeded/i.test(o))
    return { kind: "timeout", summary: first(/timed out|timeout|ETIMEDOUT/i) ?? "the run timed out", retryable: true };
  if (/error TS\d+|TypeError|type error/i.test(o) && !/\(fail\)|FAILED|AssertionError|expect\(/i.test(o))
    return { kind: "type_error", summary: first(/error TS\d+|TypeError/i) ?? "type errors", retryable: false };
  if (/SyntaxError|Build failed|compilation failed|cannot compile|error\[E\d+\]/i.test(o))
    return {
      kind: "build_error",
      summary: first(/SyntaxError|Build failed|compilation|error\[E/i) ?? "the build failed",
      retryable: false,
    };
  if (/\(fail\)|FAILED|AssertionError|expect\(|✗|failing/i.test(o))
    return {
      kind: "test_failure",
      summary: first(/\(fail\)|FAILED|AssertionError|✗/i) ?? "tests failed",
      retryable: false,
    };
  return { kind: "unknown", summary: o.trim().split(/\r?\n/).at(-1)?.slice(0, 240) || "no output", retryable: false };
}

export async function classifyFailure(
  llm: LLMClient | undefined,
  output: string,
  attribution: { projectId: string; agentId?: string; taskId?: string },
): Promise<FailureClassification> {
  const rules = classifyFailureByRules(output);
  if (!llm) return rules;
  const r = await llm
    .structured(
      {
        profile: "utility",
        maxOutputTokens: 300,
        attribution: { ...attribution, agentId: attribution.agentId ?? "utility", purpose: "classify_failure" },
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text:
                  `Classify this failed run as one of ${FAILURE_KINDS.join(", ")}. summary = the single most useful line ` +
                  `for a developer (quote the error), retryable = would re-running unchanged likely pass.\n` +
                  `A rule-based guess was "${rules.kind}".\n"""\n${output.slice(-6000)}\n"""`,
              },
            ],
          },
        ],
      },
      Classification,
    )
    .catch(() => null);
  return r?.value ?? rules;
}

/** One-paragraph summary on the utility profile; falls back to the text's head. */
export async function summarize(
  llm: LLMClient | undefined,
  text: string,
  o: { purpose: string; projectId: string; maxChars?: number },
): Promise<string> {
  const max = o.maxChars ?? 600;
  const head = text.length <= max ? text : `${text.slice(0, max - 1)}…`;
  if (!llm || text.length <= max) return head;
  const r = await llm
    .structured(
      {
        profile: "utility",
        maxOutputTokens: 400,
        attribution: { projectId: o.projectId, agentId: "utility", purpose: `summary_${o.purpose}` },
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `Summarize in at most ${max} characters, keep names, ids and numbers:\n"""\n${text.slice(0, 20_000)}\n"""`,
              },
            ],
          },
        ],
      },
      z.object({ summary: z.string().min(1) }),
    )
    .catch(() => null);
  return (r?.value.summary ?? head).slice(0, max);
}
