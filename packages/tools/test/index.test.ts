import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NoneSandbox } from "@agileforge/sandbox";
import { builtinTools, fileTag, invoke, parseJUnit, type ToolContext } from "../src/index.ts";

function ctx(): ToolContext {
  const root = mkdtempSync(join(tmpdir(), "af-tools-"));
  return {
    root,
    sandbox: new NoneSandbox({ writable: [root], denyRead: [], network: "none" }),
    agentId: "dev-01",
    taskId: "T-1",
    spillDir: join(root, ".spill"),
    seenTags: new Map(),
  };
}

test("write → read → replace edit produces a unified diff for the UI", async () => {
  const c = ctx();
  const t = builtinTools();
  const w = await invoke(
    t.get("write")!,
    { path: "src/a.ts", content: "export const a = 1;\nexport const b = 2;\n" },
    c,
  );
  expect(w.details?.added).toBe(2);
  const r = await invoke(t.get("read")!, { path: "src/a.ts" }, c);
  expect(r.content).toContain("1:export const a = 1;");
  const e = await invoke(t.get("edit")!, { path: "src/a.ts", edits: [{ oldText: "b = 2", newText: "b = 3" }] }, c);
  expect(e.content).toContain("+1 −1");
  expect(e.details?.unifiedDiff).toContain("+export const b = 3;");
  await expect(
    t.get("edit")!.run({ path: "src/a.ts", edits: [{ oldText: "export const", newText: "x" }] }, c),
  ).rejects.toThrow(/2 occurrences/);
});

test("writes outside the workspace and outside the policy are refused", async () => {
  const c = ctx();
  const t = builtinTools();
  await expect(invoke(t.get("write")!, { path: "../escape.txt", content: "x" }, c)).rejects.toThrow(/escapes/);
  c.checkWrite = () => "no lease for this path";
  await expect(invoke(t.get("write")!, { path: "ok.txt", content: "x" }, c)).rejects.toThrow(/no lease/);
});

test("hashline: applies anchored ops and rejects a stale tag", async () => {
  const c = ctx();
  const t = builtinTools("hashline");
  writeFileSync(join(c.root, "f.txt"), "one\ntwo\nthree\n");
  const tag = fileTag("one\ntwo\nthree\n");
  const r = await invoke(t.get("edit")!, { patch: `[f.txt#${tag}]\nPUT 2.=2:\n+TWO\nPUT >$:\n+four\nCUT 1.=1` }, c);
  expect(readFileSync(join(c.root, "f.txt"), "utf8")).toBe("TWO\nthree\nfour\n");
  expect(r.details?.added).toBeGreaterThan(0);
  await expect(invoke(t.get("edit")!, { patch: `[f.txt#${tag}]\nPUT 1.=1:\n+x` }, c)).rejects.toThrow(/stale tag/);
});

test("grep and glob skip ignored dirs", async () => {
  const c = ctx();
  const t = builtinTools();
  await invoke(t.get("write")!, { path: "src/x.ts", content: "const needle = 1\n" }, c);
  await invoke(t.get("write")!, { path: "node_modules/y.ts", content: "const needle = 2\n" }, c);
  const g = await invoke(t.get("grep")!, { pattern: "needle" }, c);
  expect(g.content).toContain("src/x.ts:1:");
  expect(g.content).not.toContain("node_modules");
  expect((await invoke(t.get("glob")!, { pattern: "**/*.ts" }, c)).content).toBe("src/x.ts");
});

test("shell returns results, and auto-backgrounds long commands", async () => {
  const c = ctx();
  const t = builtinTools();
  const r = await invoke(t.get("shell")!, { command: "echo hi", timeoutSec: 30, background: false }, c);
  expect(r.content).toContain("exit 0");
  const bg = await invoke(t.get("shell")!, { command: "sleep 2 && echo done", timeoutSec: 30, background: true }, c);
  const id = bg.details?.handle as string;
  expect(id).toStartWith("job_");
  const st = await invoke(t.get("shell_status")!, { id, waitSec: 10 }, c);
  expect(st.content).toContain("done");
}, 30_000);

test("git commit adds §17.3 trailers", async () => {
  const c = ctx();
  Bun.spawnSync(["git", "init", "-q"], { cwd: c.root });
  const t = builtinTools();
  await invoke(t.get("write")!, { path: "a.txt", content: "x\n" }, c);
  const r = await invoke(t.get("git_commit")!, { type: "feat", summary: "add a", body: "", reqs: ["REQ-001"] }, c);
  expect(r.content).toContain("committed");
  const log = Bun.spawnSync(["git", "log", "-1", "--format=%B"], { cwd: c.root }).stdout.toString();
  expect(log).toContain("feat(T-1): add a");
  expect(log).toContain("Agent: dev-01");
  expect(log).toContain("Reqs: REQ-001");
});

test("junit parsing", () => {
  const xml = `<testsuite><testcase classname="m" name="ok" time="0.01"/><testcase name="bad"><failure message="boom">x</failure></testcase></testsuite>`;
  expect(parseJUnit(xml)).toEqual([
    { id: "m > ok", status: "passed", durationMs: 10 },
    { id: "bad", status: "failed", message: "boom" },
  ]);
});

test("greenfield repo without package.json still detects bun from *.test.ts files", async () => {
  const c = ctx();
  const t = builtinTools();
  await invoke(
    t.get("write")!,
    { path: "src/m.ts", content: "export const m = (a: number, b: number) => a * b;\n" },
    c,
  );
  await invoke(
    t.get("write")!,
    {
      path: "src/m.test.ts",
      content:
        'import { expect, test } from "bun:test";\nimport { m } from "./m.ts";\ntest("m", () => expect(m(2, 3)).toBe(6));\n',
    },
    c,
  );
  const r = await invoke(t.get("run_tests")!, { filter: "src/m.test.ts" }, c);
  expect(r.content).toContain("PASS (bun) · 1 passed");
  const custom = await invoke(t.get("run_tests")!, { command: "bun test src" }, c);
  expect(custom.details?.tests?.length).toBe(1);
}, 60_000);

test("git_commit leaves out files outside the task's paths (leases hold at commit time)", async () => {
  const { mkdirSync } = await import("node:fs");
  const c = ctx();
  Bun.spawnSync(["git", "init", "-q"], { cwd: c.root });
  mkdirSync(join(c.root, "qa"), { recursive: true });
  mkdirSync(join(c.root, "api"), { recursive: true });
  writeFileSync(join(c.root, "qa", "a.test.ts"), "t\n");
  writeFileSync(join(c.root, "api", "generated.pyc"), "x"); // e.g. bytecode the test run produced
  const scoped = {
    ...c,
    checkWrite: (p: string) => (p.split("\\").join("/").includes("/qa/") ? undefined : "outside qa/**"),
  };
  const r = await invoke(builtinTools().get("git_commit")!, { type: "test", summary: "acceptance" }, scoped);
  expect(r.content).toContain("left out, outside this task's paths: api/generated.pyc");
  const files = Bun.spawnSync(["git", "show", "--name-only", "--format="], { cwd: c.root }).stdout.toString().trim();
  expect(files).toBe("qa/a.test.ts");
  const only = await invoke(builtinTools().get("git_commit")!, { type: "test", summary: "again" }, scoped);
  expect([only.isError, only.content]).toEqual([
    true,
    "nothing to commit inside this task's allowed paths (left out: api/generated.pyc)",
  ]);
});

test("git_commit survives a stray venv: thousands of outside paths are unstaged in chunks, summarised", async () => {
  const { mkdirSync } = await import("node:fs");
  const c = ctx();
  Bun.spawnSync(["git", "init", "-q"], { cwd: c.root });
  mkdirSync(join(c.root, "backend"), { recursive: true });
  mkdirSync(join(c.root, "venv", "Lib", "site-packages", "pkg_with_a_long_directory_name"), { recursive: true });
  writeFileSync(join(c.root, "backend", "seed.py"), "x = 1\n");
  for (let i = 0; i < 1500; i++)
    writeFileSync(join(c.root, "venv", "Lib", "site-packages", "pkg_with_a_long_directory_name", `module_${i}.py`), "");
  const scoped = {
    ...c,
    checkWrite: (p: string) => (p.split("\\").join("/").includes("/backend/") ? undefined : "outside backend/**"),
  };
  const r = await invoke(builtinTools().get("git_commit")!, { type: "feat", summary: "seed" }, scoped);
  expect(r.isError).toBeFalsy();
  expect(r.content).toContain("(1480 more)");
  const files = Bun.spawnSync(["git", "show", "--name-only", "--format="], { cwd: c.root }).stdout.toString().trim();
  expect(files).toBe("backend/seed.py");
}, 120_000);
