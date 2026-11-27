// Live-run fix: a task whose gate is `pytest tests/test_seed.py` must be allowed to write that test file.
import { expect, test } from "bun:test";
import { writablePaths } from "../src/task-card.ts";

test("test files named by test_command become writable; nothing else does", () => {
  const card = {
    allowed_paths: ["backend/database.py", "backend/seed.py"],
    test_command: "pytest tests/test_seed.py -q",
  };
  expect(writablePaths(card)).toEqual(["backend/database.py", "backend/seed.py", "tests/test_seed.py"]);
  expect(writablePaths({ allowed_paths: ["src/**"], test_command: "bun test src/a.test.ts test/b.spec.ts" })).toEqual([
    "src/**",
    "src/a.test.ts",
    "test/b.spec.ts",
  ]);
  expect(writablePaths({ allowed_paths: [], test_command: "pytest tests/test_api.py::test_create" })).toEqual([
    "tests/test_api.py",
  ]);
  // never: flags, absolute or parent paths, plain words, non-test sources
  for (const cmd of [
    "pytest -k seed",
    "pytest /etc/x_test.py",
    "pytest ../tests/test_x.py",
    "make test",
    "python backend/main.py",
  ])
    expect(writablePaths({ allowed_paths: ["a"], test_command: cmd })).toEqual(["a"]);
  expect(writablePaths({ allowed_paths: ["a"] })).toEqual(["a"]);
});
