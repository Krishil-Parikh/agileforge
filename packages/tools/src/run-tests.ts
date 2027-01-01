// run_tests: detects the project's test runner and returns structured per-test results (JUnit XML where possible).
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nestedTestEnv, normalizePytest, projectPython, pytestWithJUnit } from "@agileforge/shared";
import { z } from "zod";
import { capTail } from "./truncate.ts";
import { defineTool, type TestCaseResult, type ToolContext } from "./types.ts";

export interface Runner {
  name: string;
  command: (junit: string, filter?: string) => string;
  junit: boolean;
}

export function detectRunner(root: string, py = "python"): Runner | null {
  const has = (f: string) => existsSync(join(root, f));
  const pkg = has("package.json")
    ? (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
        scripts?: Record<string, string>;
        devDependencies?: Record<string, string>;
      })
    : null;
  if (has("bun.lock") || has("bun.lockb") || pkg?.scripts?.test?.includes("bun test"))
    return {
      name: "bun",
      junit: true,
      command: (j, f) => `bun test --reporter=junit --reporter-outfile="${j}"${f ? ` -t "${f}"` : ""}`,
    };
  if (pkg?.devDependencies?.vitest || pkg?.scripts?.test?.includes("vitest"))
    return {
      name: "vitest",
      junit: true,
      command: (j, f) => `npx vitest run --reporter=junit --outputFile="${j}"${f ? ` -t "${f}"` : ""}`,
    };
  if (pkg?.devDependencies?.jest || pkg?.scripts?.test?.includes("jest"))
    return { name: "jest", junit: false, command: (_j, f) => `npx jest${f ? ` -t "${f}"` : ""}` };
  if (pkg?.scripts?.test) return { name: "npm", junit: false, command: () => "npm test --silent" };
  // A young Python repo has no config yet, only .py files (live run: "no test runner detected" in a new project).
  const pyFiles = () => {
    try {
      return readdirSync(root).some((f) => f.endsWith(".py"));
    } catch {
      return false;
    }
  };
  if (has("pyproject.toml") || has("pytest.ini") || has("setup.cfg") || has("tests") || pyFiles())
    return {
      name: "pytest",
      junit: true,
      command: (j, f) => `${py} -m pytest -q --continue-on-collection-errors --junitxml="${j}"${f ? ` -k "${f}"` : ""}`,
    };
  if (has("go.mod")) return { name: "go", junit: false, command: () => "go test ./..." };
  if (has("Cargo.toml")) return { name: "cargo", junit: false, command: () => "cargo test" };
  // No manifest (greenfield): fall back on test-file conventions.
  if (hasFiles(root, "**/*.{test,spec}.{ts,tsx,js,mjs}") && Bun.which("bun")) return bunRunner;
  if (hasFiles(root, "**/{test_*,*_test}.py"))
    return {
      name: "pytest",
      junit: true,
      command: (j, f) => `${py} -m pytest -q --continue-on-collection-errors --junitxml="${j}"${f ? ` -k "${f}"` : ""}`,
    };
  return null;
}

/** A filter that looks like a file path is passed positionally; anything else is a test-name pattern. */
const bunFilter = (f?: string) => (!f ? "" : /[\\/]|\.(test|spec)\./.test(f) ? ` "${f}"` : ` -t "${f}"`);

const bunRunner: Runner = {
  name: "bun",
  junit: true,
  command: (j, f) => `bun test --reporter=junit --reporter-outfile="${j}"${bunFilter(f)}`,
};

function hasFiles(root: string, pattern: string): boolean {
  for (const f of new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true })) {
    if (!/(^|[\\/])(node_modules|\.git|\.agileforge)[\\/]/.test(f)) return true;
  }
  return false;
}

/** A custom `bun test …` command still gets JUnit output, so results stay structured. */
function customRunner(command: string, py = "python"): Runner {
  if (/^bun test\b/.test(command.trim()) && !command.includes("--reporter"))
    return { name: "bun", junit: true, command: (j) => `${command.trim()} --reporter=junit --reporter-outfile="${j}"` };
  // pytest: the same shape the QA gate runs (project interpreter + JUnit), so a local pass means a QA pass.
  if (pytestWithJUnit(command, "x", py))
    return { name: "pytest", junit: true, command: (j) => pytestWithJUnit(command, j, py)! };
  return { name: "custom", junit: false, command: () => normalizePytest(command, py) };
}

/** Minimal JUnit XML reader: <testcase name classname time> with <failure>/<error>/<skipped>. */
export function parseJUnit(xml: string): TestCaseResult[] {
  const out: TestCaseResult[] = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const attrs = m[1]!;
    const attr = (k: string) => new RegExp(String.raw`(?:^|\s)${k}="([^"]*)"`).exec(attrs)?.[1];
    const inner = m[3] ?? "";
    const name = attr("name") ?? "?";
    const cls = attr("classname");
    const status: TestCaseResult["status"] = /<(failure|error)\b/.test(inner)
      ? "failed"
      : /<skipped\b/.test(inner)
        ? "skipped"
        : "passed";
    const msg =
      /<(?:failure|error)\b[^>]*message="([^"]*)"/.exec(inner)?.[1] ??
      /<(?:failure|error)\b[^>]*>([\s\S]*?)</.exec(inner)?.[1];
    const time = Number(attr("time"));
    out.push({
      id: cls ? `${cls} > ${name}` : name,
      status,
      ...(Number.isFinite(time) ? { durationMs: Math.round(time * 1000) } : {}),
      ...(msg ? { message: decode(msg).slice(0, 500) } : {}),
    });
  }
  return out;
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

export async function runTests(ctx: ToolContext, filter?: string, command?: string) {
  // Same interpreter as the QA gate (shared/python.ts), so a local pass means a QA pass.
  const plan = (py: string) => (command ? customRunner(command, py) : detectRunner(ctx.root, py));
  const probe = async (c: string) =>
    (
      await ctx.sandbox.run(c, {
        cwd: ctx.root,
        timeoutMs: 60_000,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      })
    ).exitCode;
  const runner =
    plan("python")?.command("x") === plan("python3")?.command("x")
      ? plan("python")
      : plan(await projectPython(command, probe));
  if (!runner)
    return {
      ok: false,
      runner: null,
      tests: [] as TestCaseResult[],
      output: "no test runner detected",
      exitCode: null,
    };
  const out = mkdtempSync(join(tmpdir(), "af-junit-"));
  const junit = join(out, "junit.xml");
  const r = await ctx.sandbox.run(runner.command(junit, filter), {
    cwd: ctx.root,
    timeoutMs: 20 * 60_000,
    env: nestedTestEnv(out),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
    ...(ctx.onOutput ? { onOutput: ctx.onOutput } : {}),
  });
  const tests = runner.junit && existsSync(junit) ? parseJUnit(readFileSync(junit, "utf8")) : [];
  const failed = tests.filter((t) => t.status === "failed").length;
  return {
    ok: r.exitCode === 0 && failed === 0,
    runner: runner.name,
    tests,
    output: `${r.stdout}\n${r.stderr}`,
    exitCode: r.exitCode,
  };
}

export const runTestsTool = defineTool({
  name: "run_tests",
  description: "Run the project's tests (auto-detected runner) and return pass/fail per test id. Optional name filter.",
  args: z.object({
    filter: z.string().optional(),
    command: z.string().optional().describe("override the detected command"),
  }),
  mutates: false,
  async run(a, ctx) {
    const r = await runTests(ctx, a.filter, a.command);
    const passed = r.tests.filter((t) => t.status === "passed").length;
    const failed = r.tests.filter((t) => t.status === "failed");
    const lines = [
      `${r.ok ? "PASS" : "FAIL"} (${r.runner ?? "none"}) · ${passed} passed · ${failed.length} failed · exit ${r.exitCode}`,
      ...failed.slice(0, 20).map((t) => `✕ ${t.id}${t.message ? ` — ${t.message}` : ""}`),
    ];
    if (!r.tests.length) lines.push(capTail(r.output, 60, 8000).text);
    return { content: lines.join("\n"), isError: !r.ok, details: { tests: r.tests, exitCode: r.exitCode } };
  },
});
