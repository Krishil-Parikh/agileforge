// `skill_load(name)` and the skills index for an agent's mounted skills (TA §10.3, plan P8-03). The index sits in the
// cache-stable prefix (identity → role body → project instructions → skills index, slot 3); bodies load on demand,
// so twelve unused skills cost twelve lines, not twelve files.
import { homedir } from "node:os";
import { join } from "node:path";
import { defineTool, type Tool, ToolError } from "@agileforge/tools";
import { z } from "zod";
import { formatSkillsForPrompt, loadSkills, lockDrift, readSkillBody, readSkillsLock, type Skill } from "./skills.ts";

export const SKILLS_DIR = new URL("../../../skills", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

/** Override order: built-in < ~/.agileforge/skills < <repo>/.agileforge/skills. */
export function skillRoots(repo?: string, home = process.env.AGILEFORGE_HOME ?? join(homedir(), ".agileforge")) {
  return [SKILLS_DIR, join(home, "skills"), ...(repo ? [join(repo, ".agileforge", "skills")] : [])];
}

export interface MountedSkills {
  skills: Skill[];
  /** Requested names that do not exist. */
  missing: string[];
  /** Pinned in skills.lock but the SKILL.md changed since. */
  drift: string[];
}

/** Resolves an agent's skill names against the roots and the project's skills.lock. */
export function mountSkills(names: string[], opts: { repo?: string; roots?: string[] } = {}): MountedSkills {
  const all = loadSkills(opts.roots ?? skillRoots(opts.repo)).skills;
  const by = new Map(all.map((s) => [s.name, s]));
  const skills = names.map((n) => by.get(n)).filter((s): s is Skill => !!s);
  const lock = opts.repo ? readSkillsLock(opts.repo) : null;
  return {
    skills,
    missing: names.filter((n) => !by.has(n)),
    drift: lock ? lockDrift(lock, skills).filter((n) => names.includes(n)) : [],
  };
}

export function skillsIndex(m: MountedSkills): string {
  const idx = formatSkillsForPrompt(m.skills);
  if (!idx || !m.drift.length) return idx;
  return `${idx}\nNote: ${m.drift.join(", ")} changed since the project pinned them in .agileforge/skills.lock.`;
}

export function skillTools(m: MountedSkills): Tool[] {
  if (!m.skills.length) return [];
  const by = new Map(m.skills.map((s) => [s.name, s]));
  return [
    defineTool({
      name: "skill_load",
      description:
        "Load the full instructions of one of your mounted skills (listed in <available_skills>). Call it when the task matches the skill's description.",
      args: z.object({ name: z.string().min(1) }),
      mutates: false,
      async run(x) {
        const s = by.get(x.name);
        if (!s) throw new ToolError(`unknown skill "${x.name}". Mounted skills: ${[...by.keys()].join(", ")}`);
        return { content: readSkillBody(s), details: { skill: s.name, sha: s.sha } };
      },
    }),
  ];
}
