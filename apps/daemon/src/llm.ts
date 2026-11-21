// The daemon owns the only direct-mode LLM client (keys never leave this process, TA §22.3).
// Usage is attributed to agents and emitted as llm.* / cost.* events on the requesting project.
import { createLLM, type DirectLLM, loadLLMConfig } from "@agileforge/llm";
import type { ProjectHub } from "@agileforge/orchestrator";

export function createDaemonLLM(hub: ProjectHub): DirectLLM {
  const config = loadLLMConfig();
  const rt = (projectId: string) => (hub.has(projectId) ? hub.get(projectId) : undefined);
  const llm = createLLM({
    config,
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
          const spent =
            p.store.get<{ s: number | null }>("SELECT SUM(cost_usd) AS s FROM agents WHERE project_id=$p", {
              p: attribution.projectId,
            })?.s ?? 0;
          const budget = config.budgets.project_usd;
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
        const spent =
          p.store.get<{ s: number | null }>("SELECT SUM(cost_usd) AS s FROM agents WHERE project_id=$p", {
            p: attribution.projectId,
          })?.s ?? 0;
        const budget = config.budgets.project_usd;
        return spent >= budget ? { ok: false, scope: "project", spentUsd: spent, budgetUsd: budget } : { ok: true };
      },
    },
  });
  return llm;
}
