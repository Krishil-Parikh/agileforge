// A suite that starts itself ends quickly with a reason, and a timeout stops everything the suite started.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pytestPython } from "@agileforge/shared";
import { runSuite } from "../src/runner.ts";

const py = pytestPython();
const hasPytest = Bun.spawnSync([py, "-m", "pytest", "--version"], { stdout: "ignore", stderr: "ignore" }).success;

function repo(body: string): string {
  const root = mkdtempSync(join(tmpdir(), "af-nested-"));
  mkdirSync(join(root, "tests"));
  writeFileSync(join(root, "tests", "test_it.py"), body);
  return root;
}

test.skipIf(!hasPytest)(
  "a test that runs its own suite fails instead of running for ever",
  async () => {
    const root = repo(`import subprocess, sys
def test_ok():
    assert True
def test_everything():
    r = subprocess.run([sys.executable, "-m", "pytest", "tests/"], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
`);
    const r = await runSuite(root, { timeoutMs: 40_000 });
    expect(r.passed).toBe(1);
    expect(r.failed).toBe(1);
    expect(r.output).toContain("AgileForge stopped this run");
  },
  60_000,
);

test.skipIf(!hasPytest)(
  "a timed-out suite takes its children with it",
  async () => {
    const root = repo(`import subprocess, sys
CHILD = "import time\\nwhile True:\\n    open('beat', 'w').write(str(time.time()))\\n    time.sleep(0.1)"
def test_slow():
    subprocess.run([sys.executable, "-c", CHILD])
`);
    const started = Date.now();
    const r = await runSuite(root, { timeoutMs: 6000 });
    expect(r.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(25_000);
    const beat = join(root, "beat");
    expect(existsSync(beat)).toBe(true);
    await Bun.sleep(700);
    const last = statSync(beat).mtimeMs;
    await Bun.sleep(1200);
    expect(statSync(beat).mtimeMs).toBe(last);
  },
  60_000,
);
