// Setting OpenRouter up: ask the model one word with each key, and put a model at the front of every profile.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { createKeyStore } from "./auth/keys.ts";
import { ModelCatalog } from "./models/catalog.ts";
import { agileforgeHome } from "./models/catalog.user.ts";
import { OPENROUTER_BASE, OpenRouterProvider } from "./providers/openrouter.ts";
import { keyVerdict } from "./providers/openrouter-limits.ts";
import { loadLLMConfig } from "./routing/profiles.ts";
import { type ModelRef, PROFILES } from "./types.ts";

export interface OpenRouterKeyCheck {
  /** 1-based place in OPENROUTER_API_KEY; the key itself is never returned. */
  key: number;
  state: "works" | "rate_limited" | "no_credits" | "rejected" | "no_answer";
  detail?: string;
}

export function openRouterKeys(): string[] {
  return createKeyStore().all("openrouter");
}

/** One tiny request per key, all at once, with the output room agents ask for (that is what credit is held against). */
export async function checkOpenRouterKeys(model: string, keys = openRouterKeys()): Promise<OpenRouterKeyCheck[]> {
  const info = await new OpenRouterProvider({ catalog: new ModelCatalog(), apiKeys: () => keys }).modelInfo(model);
  if (!info) throw new Error(`OpenRouter has no model called ${model}`);
  if (!info.tools) throw new Error(`${model} cannot call tools, and every agent works through tools`);
  return Promise.all(
    keys.map(async (k, i): Promise<OpenRouterKeyCheck> => {
      try {
        const r = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${k}`, "content-type": "application/json" },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "Reply with the word ok." }],
            max_tokens: info.maxOutputTokens,
          }),
          signal: AbortSignal.timeout(60_000),
        });
        const text = await r.text();
        const body = JSON.parse(text) as { choices?: unknown[]; error?: { message?: string; code?: number } };
        if (r.ok && body.choices?.length) return { key: i + 1, state: "works" };
        const verdict = keyVerdict(`${body.error?.code ?? r.status}: ${text}`);
        return {
          key: i + 1,
          state: verdict?.reason ?? "no_answer",
          detail: (body.error?.message ?? `OpenRouter answered ${r.status}`).slice(0, 300),
        };
      } catch (e) {
        return { key: i + 1, state: "no_answer", detail: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
}

/**
 * Put `ref` first in every profile of ~/.agileforge/llm.yaml and keep what was there as fallbacks (another model of
 * the same provider is replaced). Everything else in the file stays; the old file is copied to llm.yaml.bak-<time>.
 */
export function putModelFirst(ref: ModelRef, home = agileforgeHome()): string[] {
  const path = join(home, "llm.yaml");
  const current = loadLLMConfig({ home });
  const file = existsSync(path) ? ((parse(readFileSync(path, "utf8")) as Record<string, unknown> | null) ?? {}) : {};
  const profiles = Object.fromEntries(
    PROFILES.map((p) => {
      const cfg = current.profiles[p];
      const rest = cfg ? [cfg.primary, ...cfg.fallbacks].filter((r) => r.provider !== ref.provider) : [];
      return [p, { primary: ref, fallbacks: rest, ...(cfg?.reasoning ? { reasoning: cfg.reasoning } : {}) }];
    }),
  );
  if (existsSync(path)) copyFileSync(path, `${path}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  writeFileSync(path, stringify({ ...file, profiles }, { aliasDuplicateObjects: false }));
  const dev = profiles.dev as { fallbacks: ModelRef[] };
  return [ref, ...dev.fallbacks].map((r) => `${r.provider}/${r.model}`);
}
