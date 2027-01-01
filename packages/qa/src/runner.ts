// Test runner used by the integrator/QA gate on candidate worktrees (TA §17.2, §19.1). Runner detection mirrors the
// `run_tests` tool (packages/tools) — qa may not import tools (TA §6.3), so the small detection table is repeated here.
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  killTree,
  nestedTestEnv,
  normalizePytest,
  ownGroup,
  projectPython,
  pytestWithJUnit,
  shellArgv,
} from "@agileforge/shared";

export interface TestCase {
  id: string;
  status: "passed" | "failed" | "skipped";
  durationMs?: number;
  message?: string;
}

export interface TestRun {
  ok: boolean;
  runner: string | null;
  command: string | null;
  tests: TestCase[];
  passed: number;
  failed: number;
  exitCode: number | null;
  output: string;
  durationMs: number;
}

export function detectCommand(
  root: string,
  junit: string,
  py = "python",
): { runner: string; command: string; junit: boolean } | null {
  const has = (f: string) => existsSync(join(root, f));
  const pkg = has("package.json")
    ? (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
        scripts?: Record<string, string>;
        devDependencies?: Record<string, string>;
      })
    : null;
  if (has("bun.lock") || has("bun.lockb") || pkg?.scripts?.test?.includes("bun test"))
    return { runner: "bun", junit: true, command: `bun test --reporter=junit --reporter-outfile="${junit}"` };
  if (pkg?.devDependencies?.vitest)
    return { runner: "vitest", junit: true, command: `npx vitest run --reporter=junit --outputFile="${junit}"` };
  if (pkg?.scripts?.test) return { runner: "npm", junit: false, command: "npm test --silent" };
  if (has("pyproject.toml") || has("pytest.ini") || has("tests"))
    return {
      runner: "pytest",
      junit: true,
      command: `${py} -m pytest -q --continue-on-collection-errors --junitxml="${junit}"`,
    };
  if (has("go.mod")) return { runner: "go", junit: false, command: "go test ./..." };
  if (has("Cargo.toml")) return { runner: "cargo", junit: false, command: "cargo test" };
  // No manifest (greenfield): fall back on test-file conventions (mirrors the run_tests tool).
  if (hasFiles(root, "**/*.{test,spec}.{ts,tsx,js,mjs}") && Bun.which("bun"))
    return { runner: "bun", junit: true, command: `bun test --reporter=junit --reporter-outfile="${junit}"` };
  if (hasFiles(root, "**/{test_*,*_test}.py"))
    return {
      runner: "pytest",
      junit: true,
      command: `${py} -m pytest -q --continue-on-collection-errors --junitxml="${junit}"`,
    };
  return null;
}

function hasFiles(root: string, pattern: string): boolean {
  for (const f of new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true })) {
    if (!/(^|[\\/])(node_modules|\.git|\.agileforge)[\\/]/.test(f)) return true;
  }
  return false;
}

/** A card/project `bun test …` override still gets JUnit output for per-test results. */
export function withJUnit(command: string, junit: string, py = "python"): { command: string; junit: boolean } {
  if (/^bun test\b/.test(command.trim()) && !command.includes("--reporter"))
    return { command: `${command.trim()} --reporter=junit --reporter-outfile="${junit}"`, junit: true };
  // pytest overrides too (live run: `pytest tests/test_seed.py` merged as "0 passed · 0 failed" — QA was blind to
  // the counts), run on the project's interpreter (`python -m pytest`; a bare `pytest` was another Python's).
  const pyCmd = pytestWithJUnit(command, junit, py);
  if (pyCmd) return { command: pyCmd, junit: true };
  return { command: normalizePytest(command, py), junit: false };
}

export function parseJUnit(xml: string): TestCase[] {
  const out: TestCase[] = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const attrs = m[1]!;
    const attr = (k: string) => new RegExp(String.raw`(?:^|\s)${k}="([^"]*)"`).exec(attrs)?.[1];
    const inner = m[3] ?? "";
    const cls = attr("classname");
    const name = attr("name") ?? "?";
    const status: TestCase["status"] = /<(failure|error)\b/.test(inner)
      ? "failed"
      : /<skipped\b/.test(inner)
        ? "skipped"
        : "passed";
    const msg = /<(?:failure|error)\b[^>]*message="([^"]*)"/.exec(inner)?.[1];
    const t = Number(attr("time"));
    out.push({
      id: cls ? `${cls} > ${name}` : name,
      status,
      ...(Number.isFinite(t) ? { durationMs: Math.round(t * 1000) } : {}),
      ...(msg ? { message: msg } : {}),
    });
  }
  return out;
}

/** Runs a command quietly in `root`; its exit code. */
export async function exitCode(root: string, command: string, timeoutMs = 60_000): Promise<number | null> {
  const p = Bun.spawn(shellArgv(command), {
    cwd: root,
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
    ...ownGroup,
  });
  const timer = setTimeout(() => killTree(p.pid, "SIGKILL"), timeoutMs);
  try {
    return await p.exited;
  } finally {
    clearTimeout(timer);
  }
}

/** Runs the suite in `root`. `override` replaces the detected command (project config / task card). */
export async function runSuite(
  root: string,
  opts: { override?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<TestRun> {
  const dir = mkdtempSync(join(tmpdir(), "af-qa-"));
  const junit = join(dir, "junit.xml");
  const plan = (py: string) =>
    opts.override ? { runner: "custom", ...withJUnit(opts.override, junit, py) } : detectCommand(root, junit, py);
  // One interpreter for QA and the developer's run_tests: the first that collects this project (shared/python.ts).
  const det =
    plan("python")?.command === plan("python3")?.command
      ? plan("python")
      : plan(await projectPython(opts.override, (c) => exitCode(root, c)));
  const started = Date.now();
  if (!det)
    return {
      ok: true,
      runner: null,
      command: null,
      tests: [],
      passed: 0,
      failed: 0,
      exitCode: 0,
      output: "no test runner detected",
      durationMs: 0,
    };
  const p = Bun.spawn(shellArgv(det.command), {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...nestedTestEnv(dir), CI: "1" },
    windowsHide: true,
    ...ownGroup,
  });
  const timer = setTimeout(() => killTree(p.pid, "SIGKILL"), opts.timeoutMs ?? 20 * 60_000);
  opts.signal?.addEventListener("abort", () => killTree(p.pid));
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  clearTimeout(timer);
  const tests = det.junit && existsSync(junit) ? parseJUnit(readFileSync(junit, "utf8")) : [];
  const failed = tests.filter((t) => t.status === "failed").length;
  return {
    ok: code === 0 && failed === 0,
    runner: det.runner,
    command: det.command,
    tests,
    passed: tests.filter((t) => t.status === "passed").length,
    failed,
    exitCode: code,
    output: `${out}\n${err}`.slice(-50_000),
    durationMs: Date.now() - started,
  };
}
