// Loads ~/.agileforge/models.json overrides: add models or change prices/limits without a release.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { BUILTIN_MODELS, ModelCatalog, type ModelInfo } from "./catalog.ts";

const ModelInfoSchema = z.object({
  provider: z.string(),
  id: z.string(),
  kind: z.enum(["chat", "embedding"]).default("chat"),
  contextWindow: z.number().int().positive().default(32_768),
  maxOutputTokens: z.number().int().nonnegative().default(8192),
  reasoning: z.boolean().default(false),
  tools: z.boolean().default(true),
  vision: z.boolean().default(false),
  price: z
    .object({ input: z.number(), output: z.number(), cachedInput: z.number().default(0) })
    .default({ input: 0, output: 0, cachedInput: 0 }),
  dim: z.number().int().positive().optional(),
});

export const UserModelsSchema = z.object({ models: z.array(ModelInfoSchema).default([]) });

export function agileforgeHome(): string {
  return process.env.AGILEFORGE_HOME ?? join(homedir(), ".agileforge");
}

export function loadCatalog(path = join(agileforgeHome(), "models.json")): ModelCatalog {
  const catalog = new ModelCatalog(BUILTIN_MODELS);
  if (!existsSync(path)) return catalog;
  const parsed = UserModelsSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) throw new Error(`invalid ${path}: ${parsed.error.message}`);
  for (const m of parsed.data.models) catalog.add(m as ModelInfo);
  return catalog;
}
