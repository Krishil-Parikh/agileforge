// GET /env: machine/toolchain scan (packages/env) + model-provider status (packages/llm).
import { scan } from "@agileforge/env";
import type { EnvReport } from "@agileforge/events";
import type { DirectLLM } from "@agileforge/llm";

let cache: { at: number; report: EnvReport } | null = null;

export async function envReport(
  llm: DirectLLM,
  opts: { fresh?: boolean; needs?: Parameters<typeof scan>[0] } = {},
): Promise<EnvReport> {
  if (!opts.fresh && !opts.needs && cache && Date.now() - cache.at < 60_000) return cache.report;
  const s = scan(
    opts.needs ?? [
      { tool: "git", neededBy: "core" },
      { tool: "bun", neededBy: "core" },
    ],
  );
  const providers = await Promise.all(
    llm.registry.list().map(async (p) => {
      const available = await p.available();
      return { id: p.id, available, models: available ? ((await p.listModels?.()) ?? []) : [] };
    }),
  );
  llm.embeddings.reset();
  const emb = await llm.embedder();
  const profiles: Record<string, string> = {};
  for (const [name] of Object.entries(llm.config.profiles)) {
    const chain = await llm.router.chain({ profile: name as never });
    profiles[name] = chain[0] ? `${chain[0].provider}/${chain[0].model}` : "unavailable";
  }
  const degraded: string[] = [];
  if (emb.tier === "none") degraded.push("no_embeddings");
  const report: EnvReport = {
    ...s.machine,
    checks: s.checks,
    llm: {
      providers,
      keysPresent: llm.keys.present(),
      embedder: {
        tier: emb.tier,
        model: emb.model ? `${emb.model.provider}/${emb.model.model}` : null,
        ...(emb.reason ? { reason: emb.reason } : {}),
      },
      profiles,
    },
    degradedModes: degraded,
    scannedAt: Date.now(),
  };
  cache = { at: Date.now(), report };
  return report;
}
