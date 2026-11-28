// Live-run fixes: pytest overrides get JUnit output (QA counted "0 passed · 0 failed") and run on the project's
// interpreter (`python -m pytest`; a bare `pytest` was MSYS2's, with no FastAPI).
import { expect, test } from "bun:test";
import { normalizePytest } from "@agileforge/shared";
import { withJUnit } from "../src/runner.ts";

test("pytest overrides: project interpreter + --junitxml; chains, existing flags and other tools are left alone", () => {
  const j = "/tmp/j.xml";
  expect(withJUnit("pytest tests/test_seed.py", j)).toEqual({
    command: `python -m pytest tests/test_seed.py --continue-on-collection-errors --junitxml="${j}"`,
    junit: true,
  });
  expect(withJUnit("python -m pytest -q", j)).toEqual({
    command: `python -m pytest -q --continue-on-collection-errors --junitxml="${j}"`,
    junit: true,
  });
  expect(withJUnit("./venv/Scripts/python -m pytest tests", j).junit).toBe(true);
  expect(withJUnit("pytest --junitxml=out.xml", j)).toEqual({
    command: "python -m pytest --junitxml=out.xml",
    junit: false,
  });
  expect(withJUnit("pytest tests && echo ok", j)).toEqual({
    command: "python -m pytest tests && echo ok",
    junit: false,
  });
  expect(withJUnit("make test", j)).toEqual({ command: "make test", junit: false });
  expect(withJUnit("bun test src", j).junit).toBe(true);
  expect(normalizePytest("pytestish")).toBe("pytestish");
});
