// Skills catalog (TA §10.3, plan P8-01): discovery, index, lock file, tag matching. Lives in `memory` so both
// `agents` (skill_load, prompt index) and `orchestrator` (the Scrum Master's lane/skill assignment, §14.3) can use it
// without crossing the §6.3 boundaries. Skills are progressive-disclosure knowledge, like the rest of memory.
// Adapted from earendil-works/pi@780bf31fca:packages/coding-agent/src/core/skills.ts — kept: discovery rules (a dir
// with SKILL.md is a skill root, no recursion below it; skip dot-dirs and node_modules), name/description
// validation per the Agent Skills spec, frontmatter name falling back to the directory name, the
// `disable-model-invocation` flag and the XML `<available_skills>` index. Changed: ignore-file handling and
// SourceInfo dropped; AgileForge frontmatter fields `stack_tags` + `required_tools`; the index tells the model to
// call `skill_load(name)` instead of reading a path; per-project pinning in `.agileforge/skills.lock` (git blob SHA).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";

/** Built-in skills shipped with AgileForge (`<repo-root>/skills`). */
export const SKILLS_DIR = new URL("../../../skills", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

/** Override order: built-in < ~/.agileforge/skills < <repo>/.agileforge/skills. */
export function skillRoots(repo?: string, home = process.env.AGILEFORGE_HOME ?? join(homedir(), ".agileforge")) {
  return [SKILLS_DIR, join(home, "skills"), ...(repo ? [join(repo, ".agileforge", "skills")] : [])];
}

const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;

export interface Skill {
  name: string;
  description: string;
  stackTags: string[];
  requiredTools: string[];
  filePath: string;
  baseDir: string;
  disableModelInvocation: boolean;
  /** Git blob SHA of SKILL.md (what `.agileforge/skills.lock` pins). */
  sha: string;
}

export interface SkillDiagnostic {
  type: "warning" | "error";
  message: string;
  path: string;
}

export interface LoadSkillsResult {
  skills: Skill[];
  diagnostics: SkillDiagnostic[];
}

/** pi utils/frontmatter.ts: `---\n yaml \n---\n body`, BOM and CRLF tolerant. */
export function parseFrontmatter<T = Record<string, unknown>>(content: string): { frontmatter: T; body: string } {
  const norm = content.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  if (!norm.startsWith("---")) return { frontmatter: {} as T, body: norm };
  const end = norm.indexOf("\n---", 3);
  if (end === -1) return { frontmatter: {} as T, body: norm };
  const parsed = parseYaml(norm.slice(4, end));
  return { frontmatter: (parsed ?? {}) as T, body: norm.slice(end + 4).trim() };
}

export function validateName(name: string): string[] {
  const errors: string[] = [];
  if (name.length > MAX_NAME_LENGTH) errors.push(`name exceeds ${MAX_NAME_LENGTH} characters (${name.length})`);
  if (!/^[a-z0-9-]+$/.test(name))
    errors.push("name contains invalid characters (must be lowercase a-z, 0-9, hyphens only)");
  if (name.startsWith("-") || name.endsWith("-")) errors.push("name must not start or end with a hyphen");
  if (name.includes("--")) errors.push("name must not contain consecutive hyphens");
  return errors;
}

function validateDescription(description: unknown): string[] {
  if (typeof description !== "string" || description.trim() === "") return ["description is required"];
  return description.length > MAX_DESCRIPTION_LENGTH
    ? [`description exceeds ${MAX_DESCRIPTION_LENGTH} characters (${description.length})`]
    : [];
}

export const gitBlobSha = (content: Buffer | string): string => {
  const buf = typeof content === "string" ? Buffer.from(content) : content;
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf]))
    .digest("hex");
};

const asList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[,\s]+/).filter(Boolean) : [];

function loadSkillFromFile(filePath: string): { skill: Skill | null; diagnostics: SkillDiagnostic[] } {
  const diagnostics: SkillDiagnostic[] = [];
  let raw: Buffer;
  let fm: Record<string, unknown>;
  try {
    raw = readFileSync(filePath);
    fm = parseFrontmatter(raw.toString("utf8")).frontmatter;
  } catch (e) {
    diagnostics.push({ type: "warning", message: e instanceof Error ? e.message : String(e), path: filePath });
    return { skill: null, diagnostics };
  }
  const baseDir = dirname(filePath);
  const name = typeof fm.name === "string" && fm.name ? fm.name : basename(baseDir);
  for (const m of [...validateDescription(fm.description), ...validateName(name)])
    diagnostics.push({ type: "warning", message: m, path: filePath });
  if (typeof fm.description !== "string" || !fm.description.trim()) return { skill: null, diagnostics };
  return {
    skill: {
      name,
      description: fm.description.trim(),
      stackTags: asList(fm.stack_tags).map((t) => t.toLowerCase()),
      requiredTools: asList(fm.required_tools),
      filePath,
      baseDir,
      disableModelInvocation: fm["disable-model-invocation"] === true,
      sha: gitBlobSha(raw),
    },
    diagnostics,
  };
}

/** pi discovery: a directory holding SKILL.md is a skill root; otherwise recurse (skipping dot-dirs and node_modules). */
export function loadSkillsFromDir(dir: string): LoadSkillsResult {
  const out: LoadSkillsResult = { skills: [], diagnostics: [] };
  if (!existsSync(dir)) return out;
  const own = join(dir, "SKILL.md");
  if (existsSync(own) && statSync(own).isFile()) {
    const r = loadSkillFromFile(own);
    if (r.skill) out.skills.push(r.skill);
    out.diagnostics.push(...r.diagnostics);
    return out;
  }
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const e of entries.sort()) {
    if (e.startsWith(".") || e === "node_modules") continue;
    const full = join(dir, e);
    let isDir = false;
    try {
      isDir = statSync(full).isDirectory();
    } catch {
      continue; // broken symlink
    }
    if (!isDir) continue;
    const sub = loadSkillsFromDir(full);
    out.skills.push(...sub.skills);
    out.diagnostics.push(...sub.diagnostics);
  }
  return out;
}

/** Loads skills from several roots; later roots override earlier ones by name (project > user > built-in). */
export function loadSkills(dirs: string[]): LoadSkillsResult {
  const byName = new Map<string, Skill>();
  const diagnostics: SkillDiagnostic[] = [];
  for (const d of dirs) {
    const r = loadSkillsFromDir(d);
    for (const s of r.skills) byName.set(s.name, s);
    diagnostics.push(...r.diagnostics);
  }
  return { skills: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), diagnostics };
}

const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** Startup-prompt index (cache-stable prefix, middleware slot 3): only name + one-line summary per skill. */
export function formatSkillsForPrompt(skills: Skill[]): string {
  const visible = skills.filter((s) => !s.disableModelInvocation);
  if (!visible.length) return "";
  const lines = [
    "The following skills provide specialized instructions for specific tasks.",
    "Call skill_load(name) to load a skill's full instructions when the task matches its description.",
    "",
    "<available_skills>",
  ];
  for (const s of visible) {
    lines.push("  <skill>");
    lines.push(`    <name>${escapeXml(s.name)}</name>`);
    lines.push(`    <description>${escapeXml(s.description.split("\n")[0]!)}</description>`);
    lines.push("  </skill>");
  }
  lines.push("</available_skills>");
  return lines.join("\n");
}

/** Full body for `skill_load` (frontmatter stripped; relative paths resolve against the skill dir). */
export function readSkillBody(skill: Skill): string {
  const { body } = parseFrontmatter(readFileSync(skill.filePath, "utf8"));
  return `# Skill: ${skill.name}\n(skill directory: ${skill.baseDir})\n\n${body}`;
}

// ---- .agileforge/skills.lock ----

export interface SkillsLock {
  version: 1;
  skills: Record<string, { sha: string; source: string }>;
}

export const skillsLockPath = (repo: string) => join(repo, ".agileforge", "skills.lock");

export function readSkillsLock(repo: string): SkillsLock | null {
  try {
    return JSON.parse(readFileSync(skillsLockPath(repo), "utf8")) as SkillsLock;
  } catch {
    return null;
  }
}

/** Pins the chosen skills at their current blob SHA (idempotent: unchanged skills keep their entry). */
export function writeSkillsLock(repo: string, skills: Skill[]): SkillsLock {
  const lock: SkillsLock = { version: 1, skills: {} };
  for (const s of [...skills].sort((a, b) => a.name.localeCompare(b.name)))
    lock.skills[s.name] = { sha: s.sha, source: s.filePath.replace(/\\/g, "/") };
  mkdirSync(dirname(skillsLockPath(repo)), { recursive: true });
  writeFileSync(skillsLockPath(repo), `${JSON.stringify(lock, null, 2)}\n`);
  return lock;
}

/** Skills whose SKILL.md no longer matches the pinned SHA (drift is reported, never silently accepted). */
export function lockDrift(lock: SkillsLock, skills: Skill[]): string[] {
  const by = new Map(skills.map((s) => [s.name, s]));
  return Object.entries(lock.skills)
    .filter(([n, e]) => by.get(n)?.sha !== e.sha)
    .map(([n]) => n);
}

/** Skills matching project stack tags (TA §10.3: the Scrum Master matches ingestion tags against stack_tags). */
export function matchSkills(skills: Skill[], tags: string[]): Skill[] {
  const t = new Set(tags.map((x) => x.toLowerCase()));
  return skills.filter((s) => s.stackTags.some((x) => t.has(x)));
}
