// Modes without new sessions + plan mode + ceremony templates (plan P8-04, P8-05).
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ceremony, MODES, ModeController, modeFragment, PROMPTS_DIR, planModeTools } from "../src/index.ts";

function fakeSession() {
  const entries: Array<{ mode: string; from: string }> = [];
  return {
    entries,
    currentMode: (fb = "development") => entries.at(-1)?.mode ?? fb,
    addMode: (mode: string, from: string) => entries.push({ mode, from }),
  };
}

test("every mode has a fragment; every ceremony template renders", () => {
  for (const m of MODES) expect(modeFragment(m)).toContain("Mode:");
  const names = readdirSync(join(PROMPTS_DIR, "ceremonies"))
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .map((f) => f.replace(/\.md$/, ""));
  expect(names.length).toBeGreaterThanOrEqual(11);
  expect(ceremony("kickoff-proposal", { "agent.role": "architect", "agent.lane": "" })).toContain("architect");
  expect(ceremony("doc-prd", { "project.name": "shop" })).toContain("REQ-001");
  expect(() => ceremony("nope", {})).toThrow(/missing ceremony/);
});

test("mode change appends to the same session and emits agent.mode_changed once", () => {
  const s = fakeSession();
  const events: unknown[] = [];
  const m = new ModeController(s, (e) => events.push(e));
  expect(m.set("meeting", "kickoff")).toBe(true);
  expect(m.set("meeting")).toBe(false);
  expect(m.current).toBe("meeting");
  expect(events).toEqual([{ from: "development", to: "meeting", reason: "kickoff" }]);
  expect(s.entries).toHaveLength(1);
});

test("exit_plan_mode: only in planning, needs a # heading, review decides", async () => {
  const s = fakeSession();
  const m = new ModeController(s);
  let approve = false;
  const [tool] = planModeTools(m, async () => ({ approved: approve, feedback: "add tests" }));
  await expect(tool!.run({ plan: "# P" }, {} as never)).rejects.toThrow(/only available in planning/);
  m.set("planning");
  await expect(tool!.run({ plan: "no heading" }, {} as never)).rejects.toThrow(/# heading/);
  const back = await tool!.run({ plan: "# Add login\n1. x" }, {} as never);
  expect(back.content).toContain("add tests");
  expect(m.current).toBe("planning");
  approve = true;
  const ok = await tool!.run({ plan: "# Add login\n1. x" }, {} as never);
  expect(ok.content).toContain("approved");
  expect(m.current).toBe("development");
});

test("cache-stable prefix is byte-identical across mode changes; only the suffix moves (TA §10.4)", async () => {
  const { MiddlewareChain } = await import("@agileforge/harness");
  const { composeMiddleware, loadProfiles, PROFILES_DIR } = await import("../src/index.ts");
  const dev = loadProfiles([PROFILES_DIR]).get("developer")!;
  const chain = new MiddlewareChain();
  for (const m of composeMiddleware({
    profile: dev,
    vars: { "agent.display_name": "Dev", "agent.id": "dev-01", "project.name": "p" },
    repo: join(import.meta.dir, "..", "..", ".."),
    skillsIndex: () => "<available_skills>x</available_skills>",
  }))
    chain.use(m);
  const run = (mode: string) => chain.run({ stable: [], volatile: [], messages: [], turn: 0, agentId: "dev-01", mode });
  const a = await run("development");
  const b = await run("meeting");
  expect(b.stable).toEqual(a.stable);
  expect(a.stable.at(-1)).toContain("available_skills");
  expect(a.volatile[0]).not.toEqual(b.volatile[0]);
});
