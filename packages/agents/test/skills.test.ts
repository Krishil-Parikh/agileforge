// Skills catalog (memory), skill_load (agents), lock file and AGENTS.md loader (plan P8-01..P8-03).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatSkillsForPrompt,
  gitBlobSha,
  loadSkills,
  lockDrift,
  matchSkills,
  readSkillBody,
  SKILLS_DIR,
  validateName,
  writeSkillsLock,
} from "@agileforge/memory";
import { loadProjectContextFiles, mountSkills, projectInstructions, skillsIndex, skillTools } from "../src/index.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "af-skills-"));

function skill(root: string, dir: string, fm: string, body = "Do the thing.") {
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, dir, "SKILL.md"), `---\n${fm}\n---\n${body}\n`);
}

test("pi discovery rules: SKILL.md roots, nested dirs, dot-dirs skipped, dir name fallback", () => {
  const root = tmp();
  skill(root, "frontend-react", "description: React UI work\nstack_tags: [react, vite]");
  skill(root, "group/backend-fastapi", "name: backend-fastapi\ndescription: FastAPI services\nstack_tags: fastapi");
  skill(root, ".hidden/secret", "description: never loaded");
  skill(root, "frontend-react/nested", "description: below a skill root, not loaded");
  skill(root, "no-desc", "name: no-desc");
  const r = loadSkills([root]);
  expect(r.skills.map((s) => s.name)).toEqual(["backend-fastapi", "frontend-react"]);
  expect(r.skills[1]!.stackTags).toEqual(["react", "vite"]);
  expect(r.diagnostics.some((d) => d.message.includes("description is required"))).toBe(true);
  expect(validateName("Bad_Name")).not.toHaveLength(0);
});

test("later roots override earlier ones; index lists names only; skill_load body strips frontmatter", () => {
  const a = tmp();
  const b = tmp();
  skill(a, "db-sqlite", "description: built-in sqlite");
  skill(b, "db-sqlite", "description: project sqlite", "Project-specific rules.");
  const { skills } = loadSkills([a, b]);
  expect(skills).toHaveLength(1);
  expect(skills[0]!.description).toBe("project sqlite");
  const idx = formatSkillsForPrompt(skills);
  expect(idx).toContain("skill_load(name)");
  expect(idx).toContain("<name>db-sqlite</name>");
  expect(idx).not.toContain("Project-specific rules");
  expect(readSkillBody(skills[0]!)).toContain("Project-specific rules.");
  expect(readSkillBody(skills[0]!)).not.toContain("description:");
});

test("skills.lock pins git blob SHAs and reports drift", () => {
  expect(gitBlobSha("hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a"); // `git hash-object`
  const root = tmp();
  const repo = tmp();
  skill(root, "data-duckdb", "description: DuckDB\nstack_tags: [duckdb, csv]");
  const s1 = loadSkills([root]).skills;
  const lock = writeSkillsLock(repo, s1);
  expect(lock.skills["data-duckdb"]!.sha).toBe(s1[0]!.sha);
  expect(lockDrift(lock, s1)).toEqual([]);
  skill(root, "data-duckdb", "description: DuckDB v2\nstack_tags: [duckdb]");
  expect(lockDrift(lock, loadSkills([root]).skills)).toEqual(["data-duckdb"]);
  expect(matchSkills(s1, ["CSV"]).map((s) => s.name)).toEqual(["data-duckdb"]);
});

test("AGENTS.md loader: global first, ancestors outermost-first, stops at root", () => {
  const outer = tmp();
  const repo = join(outer, "repo");
  const sub = join(repo, "pkg");
  const home = tmp();
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(outer, "AGENTS.md"), "OUTSIDE");
  writeFileSync(join(repo, "AGENTS.md"), "﻿repo rules");
  writeFileSync(join(sub, "CLAUDE.md"), "pkg rules");
  writeFileSync(join(home, "AGENTS.md"), "global rules");
  const files = loadProjectContextFiles({ cwd: sub, root: repo, agentDir: home });
  expect(files.map((f) => f.content)).toEqual(["global rules", "repo rules", "pkg rules"]);
  writeFileSync(join(repo, "AGENTS.override.md"), "override");
  expect(projectInstructions(repo)).toBe("Project instructions (AGENTS.override.md):\noverride");
  expect(projectInstructions(tmp())).toBe("");
});

test("starter set: 13 skills from TA §10.3 load without diagnostics", () => {
  const r = loadSkills([SKILLS_DIR]);
  expect(r.diagnostics).toEqual([]);
  expect(r.skills.map((s) => s.name)).toEqual([
    "backend-fastapi",
    "backend-node-hono",
    "data-duckdb",
    "db-postgres-migrations",
    "db-sqlite",
    "devops-docker-compose",
    "devops-github-actions",
    "docs-mermaid",
    "frontend-nextjs",
    "frontend-react",
    "ml-pytorch-training",
    "testing-playwright",
    "testing-pytest",
  ]);
  for (const s of r.skills) expect(s.stackTags.length).toBeGreaterThan(0);
  expect(matchSkills(r.skills, ["fastapi"]).map((s) => s.name)).toEqual(["backend-fastapi"]);
});

test("skill_load tool: mounted skills only, drift note, unknown names rejected (P8-03)", async () => {
  const root = tmp();
  const repo = tmp();
  skill(root, "db-sqlite", "description: SQLite\nstack_tags: [sqlite]", "Use WAL.");
  skill(root, "frontend-react", "description: React\nstack_tags: [react]");
  const m = mountSkills(["db-sqlite", "nope"], { roots: [root], repo });
  expect(m.skills.map((s) => s.name)).toEqual(["db-sqlite"]);
  expect(m.missing).toEqual(["nope"]);
  const [tool] = skillTools(m);
  expect(tool!.name).toBe("skill_load");
  const ok = await tool!.run({ name: "db-sqlite" }, {} as never);
  expect(ok.content).toContain("Use WAL.");
  await expect(tool!.run({ name: "frontend-react" }, {} as never)).rejects.toThrow(/unknown skill/);
  expect(skillsIndex(m)).not.toContain("frontend-react");
  writeSkillsLock(repo, m.skills);
  skill(root, "db-sqlite", "description: SQLite v2\nstack_tags: [sqlite]");
  expect(skillsIndex(mountSkills(["db-sqlite"], { roots: [root], repo }))).toContain(
    "changed since the project pinned",
  );
  expect(skillTools(mountSkills([], { roots: [root] }))).toEqual([]);
});
