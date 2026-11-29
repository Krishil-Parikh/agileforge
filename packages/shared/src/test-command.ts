// One pytest command shape for the developer's run_tests and the QA gate (live run, bt-live T-002: in QA's bash a
// bare `pytest` was MSYS2's pytest — its own Python, no FastAPI — while `python` had FastAPI, so a passing suite
// failed to collect in QA). `<py> -m pytest` runs on one interpreter for both; callers pass the one pytestPython()
// found working (python.ts), and the default stays `python`.

/**
 * A bare leading `pytest …` becomes `<py> -m pytest …`. A command that names its interpreter (`python -m pytest`,
 * ./venv/Scripts/python …) is the author's choice and is returned unchanged: the M7 suite pins
 * `python -m pytest -p no:asyncio` because only `python` has its FastAPI.
 */
export function normalizePytest(command: string, py = "python"): string {
  return command.trim().replace(/^pytest(?:\.exe)?(?=\s|$)/, `${py} -m pytest`);
}

/**
 * A simple pytest command (no pipes/chains, no --junitxml yet) with JUnit output added, or null for anything else.
 * The command is normalised first.
 */
export function pytestWithJUnit(command: string, junit: string, py = "python"): string | null {
  const c = normalizePytest(command, py);
  if (!/^\S*python[\d.]*(?:\.exe)?\s+-m\s+pytest(\s|$)/.test(c) || /--junit-?xml/.test(c) || /[|;&]/.test(c))
    return null;
  return `${c}${c.includes("--continue-on-collection-errors") ? "" : " --continue-on-collection-errors"} --junitxml="${junit}"`;
}
