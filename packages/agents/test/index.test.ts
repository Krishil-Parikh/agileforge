import { expect, test } from "bun:test";
import { join } from "node:path";
import { MiddlewareChain } from "@agileforge/harness";
import { composeMiddleware, loadProfiles, PROFILES_DIR, parseProfile, renderTemplate } from "../src/index.ts";

test("developer profile loads with tools, permissions and defaults", () => {
  const ps = loadProfiles([PROFILES_DIR]);
  const dev = ps.get("developer")!;
  expect(dev.model_profile).toBe("dev");
  expect(dev.tools).toContain("git_commit");
  expect(dev.permissions.shell?.["git push*"]).toBe("deny");
  expect(dev.body).toContain("{{agent.display_name}}");
});

test("frontmatter is required and validated", () => {
  expect(() => parseProfile("no frontmatter")).toThrow(/frontmatter/);
  expect(() => parseProfile("---\nmodel_profile: nope\n---\nx")).toThrow();
  expect(renderTemplate("hi {{a.b}} {{c}}", { "a.b": "x" })).toBe("hi x {{c}}");
});

test("composition: stable prefix first (cached), mode + task volatile after", async () => {
  const dev = loadProfiles([PROFILES_DIR]).get("developer")!;
  const chain = new MiddlewareChain();
  for (const m of composeMiddleware({
    profile: dev,
    vars: { "agent.display_name": "Dev BE", "agent.id": "dev-be-01", "project.name": "shop" },
    repo: join(import.meta.dir, "..", "..", ".."),
    taskCard: () => "Task T-1: do it",
  }))
    chain.use(m);
  const r = await chain.run({
    stable: [],
    volatile: [],
    messages: [],
    turn: 0,
    agentId: "dev-be-01",
    mode: "debugging",
  });
  expect(r.stable[0]).toContain("AgileForge");
  expect(r.stable[1]).toContain("You are Dev BE (dev-be-01)");
  expect(r.stable.some((s) => s.includes("AGENTS.md"))).toBe(true);
  expect(r.volatile[0]).toContain("Mode: debugging");
  expect(r.volatile).toContain("Task T-1: do it");
});

test("all role profiles load (P8-06): roles, model profiles, read-only governance", () => {
  const ps = loadProfiles([PROFILES_DIR]);
  const want: Record<string, [string, string]> = {
    "scrum-master": ["scrum_master", "cheap"],
    architect: ["architect", "architect"],
    judge: ["judge", "judge"],
    qa: ["qa", "dev"],
    verifier: ["verifier", "judge"],
    advisor: ["advisor", "advisor"],
    developer: ["developer", "dev"],
  };
  for (const [id, [role, mp]] of Object.entries(want)) {
    const p = ps.get(id)!;
    expect(p.role).toBe(role as never);
    expect(p.model_profile).toBe(mp as never);
    expect(p.body).toContain("{{agent.display_name}}");
  }
  for (const id of ["scrum-master", "architect", "judge", "advisor"]) {
    expect(ps.get(id)!.permissions.edit?.["*"]).toBe("deny");
    expect(ps.get(id)!.tools).not.toContain("write");
  }
  expect(ps.get("qa")!.permissions.edit?.["tests/**"]).toBe("allow");
  expect(ps.get("qa")!.permissions.edit?.["*"]).toBe("deny");
});
