// The daemon owns the only direct-mode LLM client (keys never leave this process, TA §22.3).
// Usage is attributed to agents and emitted as llm.* / cost.* events on the requesting project.
import {
  createLLM,
  type DirectLLM,
  FakeProvider,
  type LLMConfig,
  loadLLMConfig,
  loadRecording,
  PROFILES,
  ProviderRegistry,
} from "@agileforge/llm";
import { effectiveBudgets, type ProjectHub, spend, sprintStartedAt } from "@agileforge/orchestrator";
import { composeDaemonKernel, daemonKernel } from "./kernel.ts";

/**
 * Test/eval hook: AGILEFORGE_FAKE_SCRIPT=<recording.jsonl> makes a real daemon process answer every profile from a
 * scripted fake model (chaos tests, golden-project replays). Never set in normal use.
 */
function fakeOverride(config: LLMConfig): { registry: ProviderRegistry; config: LLMConfig } | undefined {
  const script = process.env.AGILEFORGE_FAKE_SCRIPT;
  if (!script) return undefined;
  const fake = new FakeProvider({ turns: loadRecording(script), onExhausted: "say_ok" });
  const ref = { provider: "fake", model: "fake-model" };
  const profiles = Object.fromEntries(PROFILES.map((p) => [p, { primary: ref, fallbacks: [] }]));
  return { registry: new ProviderRegistry().register(fake), config: { ...config, profiles } as LLMConfig };
}

export function createDaemonLLM(hub: ProjectHub): DirectLLM {
  const base = loadLLMConfig();
  const override = fakeOverride(base);
  const config = override?.config ?? base;
  const rt = (projectId: string) => (hub.has(projectId) ? hub.get(projectId) : undefined);
  // P12-15: providers, keys and catalog come from the kernel (the fake override is a provider swap).
  const k = override ? composeDaemonKernel({ providers: () => override.registry }) : daemonKernel();
  const llm = createLLM({
    config,
    registry: k.get("llm.providers"),
    keys: k.get("llm.keys"),
    catalog: k.get("llm.catalog"),
    sink: {
      usage({ attribution, profile, model, usage }) {
        const p = rt(attribution.projectId);
        if (!p) return;
        p.tx(() => {
          p.store.run(
            `UPDATE agents SET tokens_in = tokens_in + $i, tokens_cached = tokens_cached + $c,
               tokens_out = tokens_out + $o, cost_usd = cost_usd + $usd WHERE id = $a`,
            {
              i: usage.inputTokens,
              c: usage.cachedInputTokens,
              o: usage.outputTokens,
              usd: usage.costUsd,
              a: attribution.agentId,
            },
          );
          p.emit({
            type: "llm.usage",
            agentId: attribution.agentId,
            taskId: attribution.taskId ?? null,
            payload: {
              provider: model.provider,
              model: model.model,
              ...(profile ? { profile } : {}),
              purpose: attribution.purpose,
              ...usage,
            },
          });
          const spent = spend(p).projectUsd;
          const budget = effectiveBudgets(p, config.budgets).project_usd;
          if (spent >= budget * 0.8 && spent - usage.costUsd < budget * 0.8) {
            p.emit({ type: "cost.budget_warning", payload: { scope: "project", spentUsd: spent, budgetUsd: budget } });
          }
        });
      },
      fallback({ attribution, profile, from, to, reason }) {
        const p = rt(attribution.projectId);
        p?.tx(() =>
          p.emit({
            type: "llm.fallback",
            agentId: attribution.agentId,
            payload: { profile, from: `${from.provider}/${from.model}`, to: `${to.provider}/${to.model}`, reason },
          }),
        );
      },
      error({ attribution, model, error }) {
        const p = rt(attribution.projectId);
        p?.tx(() =>
          p.emit({
            type: "llm.error",
            agentId: attribution.agentId,
            payload: { provider: model.provider, kind: error.kind, message: error.message },
          }),
        );
      },
    },
    budget: {
      check({ attribution }) {
        const p = rt(attribution.projectId);
        if (!p) return { ok: true };
        // Per-project caps (wizard / `/budget set`), project first, then the open sprint (TA §7.3).
        const b = effectiveBudgets(p, config.budgets);
        const s = spend(p);
        if (s.projectUsd >= b.project_usd)
          return { ok: false, scope: "project", spentUsd: s.projectUsd, budgetUsd: b.project_usd };
        if (sprintStartedAt(p) && s.sprintUsd >= b.per_sprint_usd)
          return { ok: false, scope: "sprint", spentUsd: s.sprintUsd, budgetUsd: b.per_sprint_usd };
        return { ok: true };
      },
    },
  });
  // Every call, in full, into the requesting project's trace (what the SME sees under Logs / `virtualpod logs`).
  llm.onTrace = (t) => {
    const p = rt(t.attribution.projectId);
    p?.tracer.write({
      ts: t.startedAt,
      kind: "llm",
      name: t.attribution.purpose ?? t.request.profile ?? "llm",
      projectId: t.attribution.projectId,
      agentId: t.attribution.agentId,
      ...(t.attribution.taskId ? { taskId: t.attribution.taskId } : {}),
      durationMs: t.durationMs,
      ok: !t.error,
      input: t.request,
      output: t.response,
      ...(t.error ? { error: t.error } : {}),
      meta: {
        ...(t.response.model ? { model: `${t.response.model.provider}/${t.response.model.model}` } : {}),
        ...(t.response.usage ? { usage: t.response.usage } : {}),
        ...(t.request.profile ? { profile: t.request.profile } : {}),
      },
    });
  };
  return llm;
}
