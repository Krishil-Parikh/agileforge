// Live-run fix: a pytest override gets JUnit output so QA counts tests instead of trusting the exit code alone.
import { expect, test } from "bun:test";
import { withJUnit } from "../src/runner.ts";

test("pytest overrides get --junitxml; chains, existing flags and other tools are left alone", () => {
  const j = "/tmp/j.xml";
  expect(withJUnit("pytest tests/test_seed.py", j)).toEqual({
    command: `pytest tests/test_seed.py --junitxml="${j}"`,
    junit: true,
  });
  expect(withJUnit("python -m pytest -q", j).junit).toBe(true);
  expect(withJUnit("./venv/Scripts/python -m pytest tests", j).junit).toBe(true);
  expect(withJUnit("pytest --junitxml=out.xml", j).junit).toBe(false);
  expect(withJUnit("pytest tests && echo ok", j).junit).toBe(false);
  expect(withJUnit("make test", j).junit).toBe(false);
  expect(withJUnit("bun test src", j).junit).toBe(true);
});
