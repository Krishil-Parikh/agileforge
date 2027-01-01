// pytestPython: the first of python, python3 whose pytest can collect a test; AF_PYTHON pins it.
import { expect, test } from "bun:test";
import { normalizePytest, projectPython, pytestPython, pytestWithJUnit } from "../src/index.ts";

const env = {};

test("python stays first when its pytest works (bt-live: python3 lacked the project's deps)", () => {
  expect(pytestPython({ env, probe: () => 0 })).toBe("python");
});

test("a python whose pytest crashes on collection is skipped (mdlinkcheck: user-site pytest-asyncio 0.21)", () => {
  const seen: string[] = [];
  const probe = (bin: string) => (seen.push(bin), bin === "python" ? 4 : 0);
  expect(pytestPython({ env, probe })).toBe("python3");
  expect(seen).toEqual(["python", "python3"]);
});

test("neither works: fall back to python, so the failure shows in the suite output", () => {
  expect(pytestPython({ env, probe: () => 1 })).toBe("python");
});

test("AF_PYTHON pins the interpreter without probing", () => {
  expect(pytestPython({ env: { AF_PYTHON: "py -3.13" }, probe: () => 1 })).toBe("py -3.13");
});

test("a bare pytest runs on the chosen interpreter; a named interpreter is left alone", () => {
  expect(normalizePytest("pytest -q tests", "python3")).toBe("python3 -m pytest -q tests");
  // An explicitly named interpreter is the author's choice (M7 pins `python -m pytest -p no:asyncio`).
  expect(normalizePytest("python -m pytest -q", "python3")).toBe("python -m pytest -q");
  expect(normalizePytest("./venv/Scripts/python -m pytest", "python3")).toBe("./venv/Scripts/python -m pytest");
  expect(normalizePytest("pytest -q")).toBe("python -m pytest -q");
  expect(pytestWithJUnit("pytest -q", "j.xml", "python3")).toBe(
    'python3 -m pytest -q --continue-on-collection-errors --junitxml="j.xml"',
  );
});

test("the project's own tests pick the interpreter (todo-list-1: only `python` had SQLAlchemy)", async () => {
  const ran: string[] = [];
  const only = (bin: string) => async (c: string) => (ran.push(c), c.startsWith(`${bin} `) ? 0 : 2);
  const o = { env, fallback: () => "fallback" };
  expect(await projectPython("pytest tests/a.py -v", only("python"), o)).toBe("python");
  expect(ran).toEqual(["python -m pytest tests/a.py -v --collect-only -q -p no:cacheprovider"]);
  expect(await projectPython(undefined, only("python3"), o)).toBe("python3");
  expect(await projectPython("pytest", only("neither"), o)).toBe("fallback");
});

test("the project probe never runs a chained command, and AF_PYTHON still wins", async () => {
  const never = async () => {
    throw new Error("probed");
  };
  expect(await projectPython("pytest && ./deploy.sh", never, { env, fallback: () => "fallback" })).toBe("fallback");
  expect(await projectPython("pytest", never, { env: { AF_PYTHON: "py" } })).toBe("py");
});
