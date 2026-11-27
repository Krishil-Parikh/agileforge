// P11-03: Verifying runner on a real repo + real `bun test` suite. A probe closes a missing-test gap; all MET →
// merge_to_main approval → default branch fast-forwarded → completed. A failing REQ → gap in the backlog → sprint.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putDoc } from "@agileforge/docs";
import { git, INTEGRATED, revParse } from "@agileforge/gitops";
import type { LLMClient } from "@agileforge/llm";
import { docsFs, ensureRepo, ProjectHub, readProjectInput, resolveApproval, verifyingRunner } from "../src/index.ts";

const PRD =
  "# PRD\n## Requirements\n### REQ-001: Create order\nAcceptance criteria:\n- create returns 201\n" +
  "### REQ-002: Count orders\nAcceptance criteria:\n- count returns 0 when empty\n";

function project(countImpl: string) {
  const rt = new ProjectHub(mkdtempSync(join(tmpdir(), "af-verify-"))).create({
    name: "v",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  const repo = ensureRepo(rt);
  putDoc(docsFs(rt), "PRD.md", PRD);
  const w = (f: string, t: string) => {
    mkdirSync(join(repo, f, ".."), { recursive: true });
    writeFileSync(join(repo, f), t);
  };
  w("package.json", JSON.stringify({ name: "v", scripts: { test: "bun test" } }));
  w("src/orders.ts", `export const create = () => 201;\nexport const count = () => ${countImpl};\n`);
  w(
    "qa/acceptance/REQ-001.test.ts",
    'import { expect, test } from "bun:test";\nimport { create } from "../../src/orders.ts";\ntest("REQ-001 create returns 201", () => expect(create()).toBe(201));\n',
  );
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "-m",
    "feat: orders\n\nTask: T-001\nReqs: REQ-001, REQ-002",
  ]);
  git(repo, ["branch", "-f", INTEGRATED, "HEAD"]);
  return { rt, repo };
}

const PROBE =
  'import { expect, test } from "bun:test";\nimport { count } from "../../src/orders.ts";\ntest("REQ-002 count returns 0 when empty", () => expect(count()).toBe(0));\n';

function llm(calls: string[]): LLMClient {
  return {
    async structured(req: { attribution: { purpose: string }; messages: { content: { text: string }[] }[] }) {
      calls.push(req.attribution.purpose);
      if (req.attribution.purpose === "verifier_probe")
        return { value: { path: "qa/verifier/REQ-002.probe.test.ts", content: PROBE } };
      if (req.attribution.purpose === "verifier_judge")
        return { value: { covers: true, reason: "asserts the criterion" } };
      return { value: {} };
    },
  } as unknown as LLMClient;
}

test("all MET (probe for the untested REQ) → merge_to_main → main fast-forwarded → completed", async () => {
  const { rt, repo } = project("0");
  const calls: string[] = [];
  const runner = verifyingRunner({ llm: llm(calls) });
  const ac = new AbortController();
  const first = await runner.run({ rt, signal: ac.signal });
  expect(first).toEqual({ detail: "all MET — awaiting merge_to_main approval" });
  expect(calls).toContain("verifier_probe");
  const report = readFileSync(join(repo, ".team-memory", "verification.md"), "utf8");
  expect(report).toContain("| REQ-001 | ✅ MET |");
  expect(report).toContain("| REQ-002 | ✅ MET |");
  expect(report).toContain("REQ-002 count returns 0 when empty"); // evidence = the probe that ran
  expect(existsSync(join(repo, "qa", "verifier"))).toBe(false); // probes stay in the verifier worktree
  const apr = rt.repos.approvals.where({ project_id: rt.id, kind: "merge_to_main" })[0]!;
  resolveApproval(rt, apr.id, { status: "approved", response: null });
  const main = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const second = await runner.run({ rt, signal: ac.signal });
  expect(second.next).toBe("completed");
  expect(revParse(repo, main)).toBe(revParse(repo, INTEGRATED));
}, 60_000);

test("a failing requirement is NOT MET → backlog gap → sprint_planning", async () => {
  const { rt, repo } = project("1"); // count is wrong
  const out = await verifyingRunner({ llm: llm([]) }).run({ rt, signal: new AbortController().signal });
  expect(out.next).toBe("sprint_planning");
  const v = readProjectInput<{ allMet: boolean; gaps: { req: string }[] }>(rt, "verification", {
    allMet: true,
    gaps: [],
  });
  expect(v.allMet).toBe(false);
  expect(v.gaps.map((g) => g.req)).toEqual(["REQ-002"]);
  const backlog = readProjectInput<{
    epics: { id: string; stories: { tasks: { id: string; req_ids: string[] }[] }[] }[];
  }>(rt, "backlog", { epics: [] });
  const gap = backlog.epics.find((e) => e.id.startsWith("E-verify-"))!;
  expect(gap.stories[0]!.tasks.map((t) => t.req_ids)).toEqual([["REQ-002"]]);
  expect(readFileSync(join(repo, ".team-memory", "verification.md"), "utf8")).toContain("❌ NOT MET");
}, 60_000);

test("merge_to_main fast-forwards a checked-out main around the daemon's untracked live team memory", async () => {
  const { rt, repo } = project("0");
  // integrated tracks a team-memory file that the main checkout also has, untracked and newer
  const { writeFileSync: wf, mkdirSync: md } = await import("node:fs");
  const tm = join(repo, ".team-memory", "hot.md");
  git(repo, ["checkout", "-q", "-b", "tmp-int", INTEGRATED]);
  md(join(repo, ".team-memory"), { recursive: true });
  wf(tm, "hot v1\n");
  git(repo, ["add", "-f", ".team-memory/hot.md"]);
  git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "memory"]);
  git(repo, ["branch", "-f", INTEGRATED, "HEAD"]);
  const mainBranch = "main";
  git(repo, ["checkout", "-q", mainBranch]);
  wf(tm, "hot v2 (live)\n"); // untracked on main, newer than integrated's
  const runner = verifyingRunner({ llm: llm([]) });
  const ac = new AbortController();
  await runner.run({ rt, signal: ac.signal });
  const apr = rt.repos.approvals.where({ project_id: rt.id, kind: "merge_to_main" })[0]!;
  resolveApproval(rt, apr.id, { status: "approved", response: null });
  const out = await runner.run({ rt, signal: ac.signal });
  expect(out.next).toBe("completed");
  expect(revParse(repo, mainBranch)).toBe(revParse(repo, INTEGRATED));
  expect(readFileSync(tm, "utf8")).toBe("hot v2 (live)\n"); // the live copy survived on top
}, 60_000);
