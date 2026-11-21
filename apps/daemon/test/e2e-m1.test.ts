// M1 exit criterion (TA §28): one developer agent takes a hand-written task, edits in a worktree, runs tests,
// commits; the integrator merges into `integrated`; events carry live diffs. Uses the fake provider, so no network.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient, type ProjectSummary } from "@agileforge/events";
import {
  createKeyStore,
  createLLM,
  FakeProvider,
  fake,
  loadLLMConfig,
  ModelCatalog,
  ProviderRegistry,
} from "@agileforge/llm";
import { startDaemon } from "../src/index.ts";

const script = new FakeProvider({
  turns: [
    fake.toolCall(
      "write",
      { path: "src/sum.ts", content: "export const sum = (a: number, b: number) => a + b;\n" },
      "c1",
    ),
    fake.toolCall(
      "write",
      {
        path: "src/sum.test.ts",
        content:
          'import { expect, test } from "bun:test";\nimport { sum } from "./sum.ts";\ntest("sum adds", () => expect(sum(2, 3)).toBe(5));\n',
      },
      "c2",
    ),
    fake.toolCall("run_tests", { command: "bun test src" }, "c3"),
    fake.toolCall("git_commit", { type: "feat", summary: "add sum with tests", reqs: ["REQ-001"] }, "c4"),
    fake.text("Added src/sum.ts and a test; bun test passes."),
  ],
  onExhausted: "say_ok",
});
const base = loadLLMConfig({ home: "/nonexistent" });
const home = mkdtempSync(join(tmpdir(), "af-e2e-"));
const d = await startDaemon({
  home,
  register: false,
  autoApprove: true,
  llm: () =>
    createLLM({
      registry: new ProviderRegistry().register(script),
      keys: createKeyStore({ env: {}, path: "/nonexistent" }),
      catalog: new ModelCatalog(),
      config: {
        ...base,
        profiles: {
          ...base.profiles,
          dev: { primary: { provider: "fake", model: "fake-model" }, fallbacks: [] },
          cheap: { primary: { provider: "fake", model: "fake-model" }, fallbacks: [] },
        },
      },
    }),
});
afterAll(() => d.stop());
const api = new DaemonClient({ url: d.info.url, token: d.info.token });

test("M1: task card → worker edits/tests/commits → candidate QA → integrated", async () => {
  const p = await api.post<ProjectSummary>("/projects", {
    name: "m1",
    problemStatement: "sum function",
    source: { type: "greenfield" },
  });
  const r = await api.post<{ stage: string; mergeSha?: string; detail: string }>(`/projects/${p.id}/tasks/run`, {
    wait: true,
    card: {
      id: "T-001",
      title: "Add a sum function",
      req_ids: ["REQ-001"],
      allowed_paths: ["src/**"],
      acceptance: ["sum(2,3) returns 5", "a test proves it"],
      test_command: "bun test src",
    },
  });
  expect(r.stage).toBe("done");
  expect(r.mergeSha).toBeTruthy();
  const rt = d.ctx.hub.get(p.id);
  const repo = rt.project.repo_path;
  const show = Bun.spawnSync(["git", "show", "integrated:src/sum.ts"], { cwd: repo }).stdout.toString();
  expect(show).toContain("export const sum");
  const msg = Bun.spawnSync(["git", "log", "-1", "--format=%B", "af/T-001-add-a-sum-function"], {
    cwd: repo,
  }).stdout.toString();
  expect(msg).toContain("Task: T-001");
  const types: string[] = (await api.events(p.id, 0)).map((e) => e.type);
  for (const t of [
    "agent.spawned",
    "git.worktree_created",
    "tool.started",
    "file.changed",
    "tool.completed",
    "git.merge_requested",
    "qa.run_completed",
    "git.merged",
  ]) {
    expect(types).toContain(t);
  }
  const execs = rt.repos.toolExecutions.where({ project_id: p.id });
  expect(execs.every((e: { state: string }) => e.state === "COMPLETED")).toBe(true);
  expect(execs.length).toBe(4);
  expect(rt.repos.tasks.require("T-001").stage).toBe("done");
}, 180_000);
