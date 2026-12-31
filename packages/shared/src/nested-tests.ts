// A test that runs the whole suite runs itself, which runs the suite again, without end (live run: a QA agent's
// acceptance test called `pytest qa/acceptance/`; 676 processes before anyone noticed). A small pytest plugin counts
// how deep a run is and refuses the third level, so the test fails with a reason instead of filling the machine.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const PLUGIN = `import os
import pytest

_LIMIT = 2
_pid, _, _depth = os.environ.get("AF_TEST_DEPTH", "0:0").partition(":")
if _pid != str(os.getpid()):
    _depth = str(int(_depth or 0) + 1)
    os.environ["AF_TEST_DEPTH"] = str(os.getpid()) + ":" + _depth


def pytest_configure(config):
    if int(_depth) > _LIMIT and not hasattr(config, "workerinput"):
        raise pytest.UsageError(
            "AgileForge stopped this run: a test starts the test suite that contains it, which never ends. "
            "Check the behaviour directly, or run only other test files."
        )
`;

/** Writes the guard into `dir` and returns the environment that turns it on for a pytest run and all it starts. */
export function nestedTestEnv(dir: string, env: Record<string, string | undefined> = process.env) {
  writeFileSync(join(dir, "af_nested_tests.py"), PLUGIN);
  const sep = process.platform === "win32" ? ";" : ":";
  return {
    PYTHONPATH: [dir, env.PYTHONPATH].filter(Boolean).join(sep),
    PYTEST_ADDOPTS: [env.PYTEST_ADDOPTS, "-p af_nested_tests"].filter(Boolean).join(" "),
  };
}
