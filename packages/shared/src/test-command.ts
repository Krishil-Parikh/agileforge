// One pytest command shape for the developer's run_tests and the QA gate (live run, bt-live T-002: in QA's bash a
// bare `pytest` was MSYS2's pytest — its own Python, no FastAPI — while `python` had FastAPI, so a passing suite
// failed to collect in QA). `python -m pytest` always runs on the interpreter the project uses, as the detected
// default command already does.

/** A bare leading `pytest …` becomes `python -m pytest …`; anything else is returned unchanged. */
export function normalizePytest(command: string): string {
  return command.trim().replace(/^pytest(?:\.exe)?(?=\s|$)/, "python -m pytest");
}

/**
 * A simple pytest command (no pipes/chains, no --junitxml yet) with JUnit output added, or null for anything else.
 * The command is normalised first.
 */
export function pytestWithJUnit(command: string, junit: string): string | null {
  const c = normalizePytest(command);
  if (!/^\S*python[\d.]*(?:\.exe)?\s+-m\s+pytest(\s|$)/.test(c) || /--junit-?xml/.test(c) || /[|;&]/.test(c))
    return null;
  return `${c}${c.includes("--continue-on-collection-errors") ? "" : " --continue-on-collection-errors"} --junitxml="${junit}"`;
}
