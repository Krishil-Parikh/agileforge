// One advisor consultation (TA §20.1; plan P11-05): admit (daemon: per-sprint call / USD budget + "no repeat without
// new evidence") → structured AdvisorAdvice from the `advisor` profile (no tools) → cleaned → recorded in
// advisor_calls. Runs worker-side (the agent asks) through the worker's proxied LLM client; keys never leave the
// daemon. The daemon side of `admit`/`record` lives in apps/daemon (advisor-api).
import type { LLMClient } from "@agileforge/llm";
import {
  type AdvisorAdvice,
  AdvisorAdviceSchema,
  type AdvisorTopic,
  advisorPrompt,
  cleanAdvice,
  type EvidencePack,
  evidenceFingerprint,
  renderAdvisory,
  scopePack,
} from "./advisor.ts";

export interface AdvisorLedger {
  /** Daemon check: refuses over-budget calls and repeats of an already-answered evidence fingerprint. */
  admit(o: {
    topic: AdvisorTopic;
    fingerprint: string;
    taskId?: string;
  }): Promise<{ ok: true } | { ok: false; reason: string }>;
  record(o: {
    topic: AdvisorTopic;
    fingerprint: string;
    taskId?: string;
    advice: AdvisorAdvice;
    model: string;
    costUsd: number;
  }): Promise<{ id: string }>;
}

export type ConsultResult =
  | { ok: true; id: string; advice: AdvisorAdvice; text: string; model: string }
  | { ok: false; reason: string };

export async function consultAdvisor(o: {
  llm: LLMClient;
  ledger: AdvisorLedger;
  topic: AdvisorTopic;
  pack: EvidencePack;
  projectId: string;
  agentId: string;
  signal?: AbortSignal;
}): Promise<ConsultResult> {
  const pack = scopePack(o.pack);
  if (!pack.items.length)
    return { ok: false, reason: "no evidence: attach the error, failing test, diff or file you are stuck on" };
  const fingerprint = evidenceFingerprint(o.topic, pack);
  const gate = await o.ledger.admit({ topic: o.topic, fingerprint, ...(pack.taskId ? { taskId: pack.taskId } : {}) });
  if (!gate.ok) return { ok: false, reason: gate.reason };
  const r = await o.llm.structured(
    {
      profile: "advisor",
      maxOutputTokens: 2000,
      attribution: {
        projectId: o.projectId,
        agentId: o.agentId,
        ...(pack.taskId ? { taskId: pack.taskId } : {}),
        purpose: `advisor_${o.topic}`,
      },
      messages: [{ role: "user", content: [{ type: "text", text: advisorPrompt(o.topic, pack) }] }],
      ...(o.signal ? { signal: o.signal } : {}),
    },
    AdvisorAdviceSchema,
  );
  const advice = cleanAdvice(r.value);
  const model = `${r.model.provider}/${r.model.model}`;
  const costUsd = (r.usage as { costUsd?: number }).costUsd ?? 0;
  const { id } = await o.ledger.record({
    topic: o.topic,
    fingerprint,
    ...(pack.taskId ? { taskId: pack.taskId } : {}),
    advice,
    model,
    costUsd,
  });
  return { ok: true, id, advice, text: renderAdvisory(o.topic, advice), model };
}
