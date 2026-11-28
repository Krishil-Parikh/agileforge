// Live-run fix: a task whose gate is `pytest tests/test_seed.py` must be allowed to write that test file.
import { expect, test } from "bun:test";
import { writablePaths } from "../src/task-card.ts";

test("test files named by test_command become writable; nothing else does", () => {
  const card = {
    allowed_paths: ["backend/database.py", "backend/seed.py"],
    test_command: "pytest tests/test_seed.py -q",
  };
  expect(writablePaths(card)).toEqual([
    "backend/database.py",
    "backend/seed.py",
    "tests/test_seed.py",
    // pytest support files so the project's own package imports from the root (live run)
    "conftest.py",
    "pytest.ini",
    "backend/__init__.py",
    "backend/conftest.py",
    "tests/__init__.py",
    "tests/conftest.py",
  ]);
  expect(writablePaths({ allowed_paths: ["src/**"], test_command: "bun test src/a.test.ts test/b.spec.ts" })).toEqual([
    "src/**",
    "src/a.test.ts",
    "test/b.spec.ts",
  ]);
  expect(writablePaths({ allowed_paths: [], test_command: "pytest tests/test_api.py::test_create" })).toContain(
    "tests/test_api.py",
  );
  // never: flags, absolute or parent paths, plain words, non-test sources
  for (const cmd of [
    "pytest -k seed",
    "pytest /etc/x_test.py",
    "pytest ../tests/test_x.py",
    "make test",
    "python backend/main.py",
  ])
    expect(
      writablePaths({ allowed_paths: ["a"], test_command: cmd }).filter(
        (p) => !/(^|\/)(conftest|__init__)\.py$|^pytest\.ini$/.test(p),
      ),
    ).toEqual(["a"]);
  expect(writablePaths({ allowed_paths: ["a"] })).toEqual(["a"]);
});

test("QA feedback names the exact gate command and spots the project's own package", async () => {
  const { qaRunHint } = await import("../src/single-task.ts");
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const wt = mkdtempSync(join(tmpdir(), "af-hint-"));
  mkdirSync(join(wt, "backend"));
  const own = qaRunHint("pytest tests/test_seed.py", "E   ModuleNotFoundError: No module named 'backend'", wt);
  expect(own).toContain("`pytest tests/test_seed.py`");
  expect(own).toContain("own package");
  const dep = qaRunHint("pytest", "E   ModuleNotFoundError: No module named 'fastapi'", wt);
  expect(dep).not.toContain("own package");
});

test("the drift detector judges against the same writable paths the worker enforces", async () => {
  const { taskPaths } = await import("../src/supervisor.ts");
  const spec =
    "id: T-001\ntitle: seed import\nallowed_paths:\n  - backend/seed.py\ntest_command: pytest tests/test_seed.py\n";
  expect(taskPaths(spec)).toEqual(expect.arrayContaining(["backend/seed.py", "tests/test_seed.py", "conftest.py"]));
  expect(taskPaths("allowed_paths: [a/**, b.ts]")).toEqual(["a/**", "b.ts"]); // not a card: regex fallback
});

test("test files are always writable by the agent, but never part of the path leases", async () => {
  const { TEST_GLOBS } = await import("../src/task-card.ts");
  const card = { allowed_paths: ["splitter.py"], test_command: undefined };
  expect(writablePaths(card)).toEqual(["splitter.py"]); // leases stay narrow
  const globs = TEST_GLOBS.map((g) => new Bun.Glob(g));
  for (const f of ["tests/test_loader.py", "test_splitter.py", "src/a.test.ts", "pkg/x_test.go"])
    expect(globs.some((g) => g.match(f))).toBe(true);
  expect(globs.some((g) => g.match("splitter/loader.py"))).toBe(false);
});
