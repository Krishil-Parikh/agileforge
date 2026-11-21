// Prompt composition (TA §10.4):
//   [identity] + [role profile body] + [project instructions] + [skills index]   ← cache-stable prefix
//   + [mode fragment] + [task context] + [relevant memory] + [recent events]      ← volatile suffix
// Implemented as harness middleware so ordering is explicit and cache-friendly.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { instructions, type Middleware, volatileContext } from "@agileforge/harness";
import { type Profile, renderTemplate } from "./profile-loader.ts";

export const PROMPTS_DIR = join(import.meta.dir, "..", "..", "..", "prompts");

export function readPrompt(rel: string, dir = PROMPTS_DIR): string {
  const p = join(dir, rel);
  return existsSync(p) ? readFileSync(p, "utf8").trim() : "";
}

export const modeFragment = (mode: string, dir = PROMPTS_DIR) =>
  readPrompt(join("modes", `${mode.replace(/_/g, "-")}.md`), dir);

/** AGENTS.md / CLAUDE.md-style project instructions from the repo root (pi's instructions loader pattern). */
export function projectInstructions(repo: string): string {
  for (const f of ["AGENTS.md", "CLAUDE.md", ".agileforge/instructions.md"]) {
    const p = join(repo, f);
    if (existsSync(p)) return `Project instructions (${f}):\n${readFileSync(p, "utf8").trim().slice(0, 8000)}`;
  }
  return "";
}

export interface ComposeInput {
  profile: Profile;
  vars: Record<string, string>;
  repo: string;
  skillsIndex?: () => string;
  constraints?: () => string;
  taskCard?: () => string;
  memoryPack?: (mode: string) => string | Promise<string>;
  recentEvents?: () => string;
  promptsDir?: string;
}

export function composeMiddleware(c: ComposeInput): Middleware[] {
  const dir = c.promptsDir ?? PROMPTS_DIR;
  return [
    instructions(() =>
      [
        readPrompt("identity.md", dir),
        renderTemplate(c.profile.body, c.vars),
        projectInstructions(c.repo),
        c.skillsIndex?.() ?? "",
      ].filter(Boolean),
    ),
    volatileContext("mode", 41, (req) => modeFragment(req.mode, dir)),
    volatileContext("constraints", 42, () => c.constraints?.() ?? ""),
    volatileContext("task", 43, () => c.taskCard?.() ?? ""),
    volatileContext("memory", 50, (req) => c.memoryPack?.(req.mode) ?? ""),
    volatileContext("recent-events", 55, () => c.recentEvents?.() ?? ""),
  ];
}
