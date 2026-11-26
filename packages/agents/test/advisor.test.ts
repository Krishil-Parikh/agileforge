// P11-05: advise-only consultations — scoped evidence, repeat refusal on unchanged evidence, cleaned advice.
import { expect, test } from "bun:test";
import type { LLMClient } from "@agileforge/llm";
import {
  type AdvisorAdvice,
  type AdvisorLedger,
  cleanAdvice,
  consultAdvisor,
  evidenceFingerprint,
  renderAdvisory,
  scopePack,
} from "../src/index.ts";

const pack = (question: string, err = "TypeError: x is undefined at orders.ts:12") => ({
  question,
  taskId: "T-001",
  items: [
    { kind: "error" as const, ref: "run_tests", text: err },
    { kind: "file" as const, ref: "src/orders.ts", text: "export const x = y.z;" },
  ],
});

const ADVICE: AdvisorAdvice = {
  diagnosis: "y is not initialised before orders.ts:12 reads y.z",
  rootCauseHypotheses: [
    { hypothesis: "import order: y set after module load", evidence: ["[1]", "src/orders.ts"], confidence: "high" },
  ],
  recommendedSteps: [
    "Initialise y in orders.ts before use",
    "Looks good",
    "Initialise y in orders.ts before use",
    "Add a unit test for empty y",
  ],
  risks: ["Other modules may rely on lazy init"],
  validation: ["run_tests passes and the TypeError is gone"],
};

function memLedger() {
  const seen = new Set<string>();
  const rows: unknown[] = [];
  const ledger: AdvisorLedger = {
    admit: async ({ fingerprint }) =>
      seen.has(fingerprint)
        ? { ok: false, reason: "already answered for this evidence — add new evidence" }
        : { ok: true },
    record: async (r) => {
      seen.add(r.fingerprint);
      rows.push(r);
      return { id: `adv-${rows.length}` };
    },
  };
  return { ledger, rows };
}

const llm = (calls: unknown[]) =>
  ({
    structured: async (req: unknown) => {
      calls.push(req);
      return {
        value: ADVICE,
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, costUsd: 0.01 },
        model: { provider: "fake", model: "m" },
      };
    },
  }) as unknown as LLMClient;

test("fingerprint follows the evidence, not the wording or order", () => {
  const a = pack("why does it crash?");
  const b = { ...pack("WHY is it crashing??"), items: [...a.items].reverse() };
  expect(evidenceFingerprint("debugging", a)).toBe(evidenceFingerprint("debugging", b));
  expect(evidenceFingerprint("debugging", a)).not.toBe(evidenceFingerprint("debugging", pack("q", "RangeError at 13")));
  expect(evidenceFingerprint("debugging", a)).not.toBe(evidenceFingerprint("security", a));
  expect(
    scopePack({
      question: "q",
      items: Array.from({ length: 40 }, (_, i) => ({ kind: "log" as const, ref: `${i}`, text: "x".repeat(9000) })),
    }).items,
  ).toHaveLength(24);
});

test("consult: advisor profile, no tools, cleaned + recorded; repeat without new evidence refused", async () => {
  const calls: { profile: string; tools?: unknown }[] = [];
  const { ledger, rows } = memLedger();
  const first = await consultAdvisor({
    llm: llm(calls),
    ledger,
    topic: "debugging",
    pack: pack("why?"),
    projectId: "p",
    agentId: "dev-01",
  });
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  expect(calls[0]!.profile).toBe("advisor");
  expect(calls[0]!.tools).toBeUndefined(); // advise-only: no tools at all
  expect(first.advice.recommendedSteps).toEqual([
    "Initialise y in orders.ts before use",
    "Add a unit test for empty y",
  ]);
  expect(first.text).toStartWith('<advisory topic="debugging" guidance="weigh, don\'t blindly obey">');
  expect(rows).toHaveLength(1);
  const again = await consultAdvisor({
    llm: llm(calls),
    ledger,
    topic: "debugging",
    pack: pack("please, why??"),
    projectId: "p",
    agentId: "dev-01",
  });
  expect(again).toEqual({ ok: false, reason: "already answered for this evidence — add new evidence" });
  expect(calls).toHaveLength(1);
  const newer = await consultAdvisor({
    llm: llm(calls),
    ledger,
    topic: "debugging",
    pack: pack("why?", "RangeError now"),
    projectId: "p",
    agentId: "dev-01",
  });
  expect(newer.ok).toBe(true);
  const none = await consultAdvisor({
    llm: llm(calls),
    ledger,
    topic: "debugging",
    pack: { question: "help", items: [] },
    projectId: "p",
    agentId: "dev-01",
  });
  expect(none.ok).toBe(false);
});

test("rendering escapes evidence text", () => {
  const t = renderAdvisory("security", cleanAdvice({ ...ADVICE, diagnosis: "<script> in </advisory>" }));
  expect(t).toContain("&lt;script&gt; in &lt;/advisory&gt;");
  expect(t.match(/<\/advisory>/g)).toHaveLength(1);
});
