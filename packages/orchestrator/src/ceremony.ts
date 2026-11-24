// Ceremony prompt loading for project-level meetings (plan P8-18; TA §15). The template bodies live in
// `prompts/ceremonies/*.md` (a data directory at the repo root, same files @agileforge/agents uses for worker
// agents). The orchestrator may not import `agents` (TA §6.3), so it reads the same files through this tiny
// loader; placeholder semantics match agents.renderTemplate: `{{dotted.key}}` is replaced when present, and
// unknown placeholders stay visible so a missing variable is obvious in the transcript.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Repo root relative to this file (packages/orchestrator/src → repo root). */
function repoRoot(): string {
  return join(import.meta.dir, "..", "..", "..");
}

const cache = new Map<string, string>();
function template(path: string): string | null {
  const hit = cache.get(path);
  if (hit !== undefined) return hit || null;
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    text = "";
  }
  cache.set(path, text);
  return text || null;
}

export function renderTemplate(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{([\w.-]+)\}\}/g, (m, key: string) => (key in vars ? vars[key]! : m));
}

export function ceremony(
  name: string,
  vars: Record<string, string> = {},
  dir = join(repoRoot(), "prompts", "ceremonies"),
): string {
  const path = join(dir, `${name}.md`);
  const t = existsSync(path) ? readFileSync(path, "utf8") : template(path);
  if (!t) throw new Error(`missing ceremony template ${path}`);
  return renderTemplate(t, vars);
}

/** The meeting mode fragment, appended to every participant's system prompt (TA §10 modes). */
export function meetingMode(dir = join(repoRoot(), "prompts", "modes")): string {
  const t = template(join(dir, "meeting.md"));
  return t ?? "Mode: meeting. Answer only the question asked, take a clear position, and cite evidence.";
}

/** Test hook. */
export function clearCeremonyCache(): void {
  cache.clear();
}
