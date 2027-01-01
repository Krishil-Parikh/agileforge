// Which Python runs pytest for the developer's run_tests and the QA gate: the first of `python`, `python3` on whose
// interpreter pytest can actually collect a test. `python` stays first (live run, bt-live T-002: MSYS2's python3
// lacked the project's FastAPI while `python` had it). Live run, mdlinkcheck T-001: `python` was Python 3.11 with a
// user-site pytest-asyncio 0.21 that crashes pytest 9 during collection ("'FixtureManager' object has no attribute
// '_arg2fixturedefs'"), so QA failed a suite that passed on the developer's python3 (3.13), on every attempt.
// `--version` loads no collection hooks and passes on a broken install, so the probe collects a real one-line test.
// AF_PYTHON pins the choice.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizePytest } from "./test-command.ts";

export const PYTHON_CANDIDATES = ["python", "python3"] as const;
const PROBE_FILE = "test_af_probe.py";

/** Exit code of `<bin> -m pytest` collecting one trivial test in `dir`. */
export type PytestProbe = (bin: string, dir: string) => number;

const spawnProbe: PytestProbe = (bin, dir) => {
  const path = Bun.which(bin);
  if (!path) return 127;
  try {
    // Run inside the probe dir (its pytest.ini stops the rootdir search): from the caller's cwd pytest walked the
    // whole checkout, node_modules included, and the probe took ~28 s instead of under one.
    const p = Bun.spawnSync([path, "-m", "pytest", "-q", "-p", "no:cacheprovider", "--collect-only", PROBE_FILE], {
      cwd: dir,
      stdout: "ignore",
      stderr: "ignore",
      timeout: 60_000,
    });
    return p.exitCode ?? 1;
  } catch {
    return 1;
  }
};

let cached: string | undefined;

/** The interpreter name to put in front of `-m pytest` (cached for the process). */
export function pytestPython(
  opts: { probe?: PytestProbe; env?: Record<string, string | undefined>; fresh?: boolean } = {},
): string {
  const pinned = (opts.env ?? process.env).AF_PYTHON;
  if (pinned) return pinned;
  if (cached && !opts.fresh && !opts.probe) return cached;
  const probe = opts.probe ?? spawnProbe;
  const dir = mkdtempSync(join(tmpdir(), "af-pyprobe-"));
  let chosen: string = PYTHON_CANDIDATES[0];
  try {
    writeFileSync(join(dir, PROBE_FILE), "def test_ok():\n    pass\n");
    writeFileSync(join(dir, "pytest.ini"), "[pytest]\n");
    chosen = PYTHON_CANDIDATES.find((bin) => probe(bin, dir) === 0) ?? PYTHON_CANDIDATES[0];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (!opts.probe) cached = chosen;
  return chosen;
}

/**
 * The interpreter for one project: the first that can collect the project's own tests. A one-line probe cannot tell
 * (live run, todo-list-1 T-001: `python` crashed on the probe because of an old pytest-asyncio, which the project's
 * pytest.ini turns off, so QA used MSYS2's python3, which has no SQLAlchemy, and failed a suite that passed).
 * `run` executes a command line where the tests will run (the sandbox, for an agent) and returns its exit code.
 * Falls back to pytestPython() when neither can collect.
 */
export async function projectPython(
  command: string | undefined,
  run: (command: string) => Promise<number | null>,
  opts: { env?: Record<string, string | undefined>; fallback?: () => string } = {},
): Promise<string> {
  const pinned = (opts.env ?? process.env).AF_PYTHON;
  if (pinned) return pinned;
  const fallback = opts.fallback ?? pytestPython;
  const own = command?.trim() ?? "pytest";
  if (!/^pytest(?:\.exe)?(?=\s|$)/.test(own) || /[|;&<>\n]/.test(own)) return fallback();
  for (const bin of PYTHON_CANDIDATES)
    if ((await run(`${normalizePytest(own, bin)} --collect-only -q -p no:cacheprovider`)) === 0) return bin;
  return fallback();
}
