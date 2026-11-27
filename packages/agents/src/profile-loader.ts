// Agent role profiles as markdown files with YAML frontmatter (TA §10.2). Format copied from OpenCode's agent
// definitions (vendor/opencode/packages/core/src/plugin/agent.ts: description, mode, permissions + prompt body),
// extended with AgileForge fields: role, model_profile, edit_strategy, tools, sandbox, max_turns_per_task.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

const PermissionMap = z.record(z.string(), z.enum(["allow", "ask", "deny"]));

export const ProfileSchema = z.object({
  id: z.string(),
  description: z.string().default(""),
  role: z
    .enum(["scrum_master", "architect", "developer", "qa", "verifier", "judge", "advisor", "utility"])
    .default("developer"),
  model_profile: z.enum(["dev", "architect", "judge", "advisor", "cheap", "utility"]).default("dev"),
  edit_strategy: z.enum(["replace", "hashline"]).default("replace"),
  tools: z.array(z.string()).default([]),
  permissions: z.record(z.string(), PermissionMap).default({}),
  sandbox: z.enum(["srt", "docker", "none"]).default("srt"),
  max_turns_per_task: z.number().int().positive().default(120),
  mode: z.string().default("development"),
  /** Kernel plugin bundle from profiles/presets/ (P12-16); unset = the full developer set. */
  preset: z.string().optional(),
});

export type ProfileMeta = z.infer<typeof ProfileSchema>;

export interface Profile extends ProfileMeta {
  body: string;
  path: string;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parseProfile(text: string, path = "<inline>"): Profile {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error(`${path}: missing YAML frontmatter`);
  const meta = ProfileSchema.parse({ id: basename(path, ".md"), ...(parseYaml(m[1]!) as object) });
  return { ...meta, body: m[2]!.trim(), path };
}

export function loadProfile(path: string): Profile {
  return parseProfile(readFileSync(path, "utf8"), path);
}

/** Loads every `*.md` in the profile directories; later directories override earlier ones (project > user > built-in). */
export function loadProfiles(dirs: string[]): Map<string, Profile> {
  const out = new Map<string, Profile>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".md") || f === "README.md") continue;
      const p = loadProfile(join(dir, f));
      out.set(p.id, p);
    }
  }
  return out;
}

/** `{{agent.display_name}}`-style templating for profile bodies. Unknown keys stay visible. */
export function renderTemplate(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (all, k: string) => vars[k] ?? all);
}
