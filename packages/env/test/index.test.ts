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

test("real scan of this machine returns a check per tool", { timeout: 120_000 }, () => {
  const r = scan([{ tool: "git", neededBy: "core" }]);
  expect(r.checks.find((c) => c.id === "git")?.found).toBeTruthy();
  expect(r.machine.ramGb).toBeGreaterThan(0);
  const s = summarize(r.checks);
  expect(s.ok + s.missing + s.optional).toBe(r.checks.length);
});
