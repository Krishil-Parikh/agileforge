import { expect, test } from "bun:test";
import { checkTool, compareVersions, type Runner, scan, summarize, toolById } from "../src/index.ts";

const fakeRunner =
  (outputs: Record<string, { code: number; out: string }>): Runner =>
  (cmd) =>
    outputs[cmd.join(" ")] ?? null;

test("version gate and missing/optional classification", () => {
  const run = fakeRunner({ "git --version": { code: 0, out: "git version 2.30.1" } });
  expect(checkTool(toolById("git")!, run).status).toBe("outdated");
  expect(checkTool(toolById("gh")!, run).status).toBe("optional");
  expect(checkTool(toolById("gh")!, run, ["stack:github"]).status).toBe("missing");
  expect(compareVersions("2.50.1", "2.38")).toBeGreaterThan(0);
});

test("docker installed but daemon down is degraded, not ok", () => {
  const run = fakeRunner({
    "docker --version": { code: 0, out: "Docker version 27.1.1" },
    "docker info --format {{.ServerVersion}}": { code: 1, out: "Cannot connect" },
  });
  const c = checkTool(toolById("docker")!, run);
  expect(c.status).toBe("degraded");
  expect(c.version).toBe("27.1.1");
});

test("real scan of this machine returns a check per tool", () => {
  const r = scan([{ tool: "git", neededBy: "core" }]);
  expect(r.checks.find((c) => c.id === "git")?.found).toBeTruthy();
  expect(r.machine.ramGb).toBeGreaterThan(0);
  const s = summarize(r.checks);
  expect(s.ok + s.missing + s.optional).toBe(r.checks.length);
}, 120_000);

import { constraintsFor, install, modeById, needsFromTags, needsFromTask, recipesFor, replan } from "../src/index.ts";

test("recipes exist per OS and show undo", () => {
  expect(recipesFor("docker", "win32")[0]?.command).toContain("winget");
  expect(recipesFor("git", "linux")[0]?.elevated).toBe(true);
  expect(recipesFor("srt-windows", "win32")[0]?.undo).toContain("windows-uninstall");
  expect(recipesFor("nope")).toEqual([]);
});

test("needs from stack tags and task cards", () => {
  const n = needsFromTags(["nextjs", "postgres"]);
  expect(n.map((x) => x.tool)).toEqual(expect.arrayContaining(["git", "node", "ts-lsp", "docker"]));
  expect(needsFromTask("T-21", "add docker compose for postgres")[0]).toEqual({
    tool: "docker",
    neededBy: "task:T-21",
  });
});

test("degraded modes block only matching tasks and add constraints", () => {
  const r = replan(
    ["no_docker"],
    [
      { id: "T-1", text: "Orders API" },
      { id: "T-2", text: "Write docker-compose.yml for the stack" },
    ],
  );
  expect(r.ok).toEqual(["T-1"]);
  expect(r.blocked[0]).toMatchObject({ taskId: "T-2", mode: "no_docker" });
  expect(modeById("no_lsp:python")?.fixedBy).toEqual(["pyright"]);
  expect(constraintsFor(["no_docker", "no_embeddings"]).split("\n")).toHaveLength(2);
});

test("installer streams output, verifies, and tries the next recipe", async () => {
  const out: string[] = [];
  const r = await install("fake-tool", {
    recipes: [
      { manager: "x", command: "exit 3", elevated: false },
      { manager: "y", command: "echo installed", elevated: false },
    ],
    verify: () => true, // only consulted after a zero exit
    onOutput: (c) => out.push(c),
  });
  expect(r.ok).toBe(true);
  expect(r.attempts.map((a) => a.exitCode)).toEqual([3, 0]);
  expect(out.join("")).toContain("installed");
}, 60_000);
