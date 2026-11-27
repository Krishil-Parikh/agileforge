// Named profiles → models (TA §7.3), loaded from ~/.agileforge/llm.yaml with a per-project override.
// Role routing follows Oh-My-Pi's model roles (vendor/oh-my-pi/packages/coding-agent/src/config/model-roles.ts):
// agents never name a model; they ask for a role/profile and config decides.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { agileforgeHome } from "../models/catalog.user.ts";

const Ref = z.object({ provider: z.string(), model: z.string() });
const ProfileCfg = z.object({
  primary: Ref,
  fallbacks: z.array(Ref).default([]),
  reasoning: z.enum(["off", "low", "medium", "high"]).optional(),
});
const EmbedCfg = z.object({
  primary: Ref,
  fallbacks: z.array(Ref).default([]),
  on_none: z.enum(["degrade", "error"]).default("degrade"),
});

export const LLMConfigSchema = z.object({
  profiles: z
    .object({
      dev: ProfileCfg,
      architect: ProfileCfg,
      judge: ProfileCfg,
      advisor: ProfileCfg,
      cheap: ProfileCfg,
      utility: ProfileCfg,
    })
    .partial()
    .default({}),
  embed: EmbedCfg.optional(),
  budgets: z
    .object({
      project_usd: z.number().positive().default(40),
      per_sprint_usd: z.number().positive().default(10),
      advisor_calls_per_sprint: z.number().int().nonnegative().default(6),
    })
    .default({}),
});

export type LLMConfig = z.infer<typeof LLMConfigSchema>;
export type ProfileConfig = z.infer<typeof ProfileCfg>;
export type EmbedConfig = z.infer<typeof EmbedCfg>;

/** `auto` = first installed Ollama chat model matching a preference list (resolved by the router). */
export const AUTO = "auto";

export const DEFAULT_LLM_YAML = `# AgileForge LLM profiles (TA §7.3). Providers enabled for now: ollama, google (Gemini).
# "auto" picks the best installed Ollama model. Gemini entries are skipped when GEMINI_API_KEY is not set.
# gemini-2.5-* is closed to new API users; pro models may have no free-tier quota, so each profile falls back to flash.
profiles:
  dev:       { primary: { provider: ollama, model: auto },                 fallbacks: [ { provider: google, model: gemini-3.5-flash }, { provider: google, model: gemini-3.5-flash-lite } ] }
  architect: { primary: { provider: google, model: gemini-3.1-pro-preview }, fallbacks: [ { provider: google, model: gemini-3.5-flash }, { provider: ollama, model: auto } ] }
  judge:     { primary: { provider: google, model: gemini-3.1-pro-preview }, fallbacks: [ { provider: google, model: gemini-3.5-flash }, { provider: ollama, model: auto } ] }
  advisor:   { primary: { provider: google, model: gemini-3.1-pro-preview }, fallbacks: [ { provider: google, model: gemini-3.5-flash }, { provider: ollama, model: auto } ], reasoning: high }
  cheap:     { primary: { provider: google, model: gemini-3.5-flash-lite },  fallbacks: [ { provider: google, model: gemini-3.5-flash }, { provider: ollama, model: auto } ] }
  utility:   { primary: { provider: google, model: gemini-3.5-flash-lite },  fallbacks: [ { provider: google, model: gemini-3.5-flash }, { provider: ollama, model: auto } ] }
embed:
  primary:   { provider: ollama, model: auto }
  fallbacks:
    - { provider: google, model: gemini-embedding-001 }
    - { provider: local,  model: Xenova/bge-small-en-v1.5 }
  on_none: degrade
budgets: { project_usd: 40, per_sprint_usd: 10, advisor_calls_per_sprint: 6 }
`;

function readYaml(path: string): unknown {
  return existsSync(path) ? parseYaml(readFileSync(path, "utf8")) : undefined;
}

function merge(a: Record<string, unknown>, b: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!b) return a;
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const av = out[k];
    out[k] =
      av && typeof av === "object" && !Array.isArray(av) && v && typeof v === "object" && !Array.isArray(v)
        ? merge(av as Record<string, unknown>, v as Record<string, unknown>)
        : v;
  }
  return out;
}

/** Built-in defaults ← ~/.agileforge/llm.yaml ← <repo>/.agileforge/llm.yaml. */
export function loadLLMConfig(opts: { home?: string; repo?: string } = {}): LLMConfig {
  const base = parseYaml(DEFAULT_LLM_YAML) as Record<string, unknown>;
  const user = readYaml(join(opts.home ?? agileforgeHome(), "llm.yaml")) as Record<string, unknown> | undefined;
  const proj = opts.repo
    ? (readYaml(join(opts.repo, ".agileforge", "llm.yaml")) as Record<string, unknown> | undefined)
    : undefined;
  return LLMConfigSchema.parse(merge(merge(base, user), proj));
}

/** Preference order when resolving `auto` against installed Ollama models. */
export const OLLAMA_AUTO_PREFERENCE = [
  /qwen2\.5-coder/i,
  /qwen3-coder/i,
  /deepseek-coder/i,
  /qwen3/i,
  /qwen2\.5/i,
  /llama3\.[1-9]/i,
  /mistral|gemma/i,
  /.*/,
];
