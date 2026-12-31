// Flaky policy (plan P9-09; TA §19): a failing test is re-run once, in isolation, on the same candidate.
// Pass on re-run ⇒ flaky: it does NOT block the merge, it is marked (for the QA screen's flaky list) and a
// small fix task card is produced for the sprint backlog. Still failing ⇒ stable failure, blocks.
import { killTree, ownGroup, pytestPython } from "@agileforge/shared";
import { shell, type TestRun } from "./runner.ts";

export interface FlakyOutcome {
  testId: string;
  message?: string;
  flaky: boolean;
  rerunExitCode: number | null;
}

export interface FlakyReport {
  flaky: FlakyOutcome[];
  stableFailures: string[];
  /** Ready-to-insert task card (orchestrator owns persistence; the shape matches §16.1). */
  fixTasks: { id: string; title: string; lane: string; acceptance: string[]; estimate: "S" }[];
  /** Suite report with flaky tests treated as passed. */
  effectiveRun: TestRun;
}

/** Build the scoped re-run command for one failed test (bun / vitest / pytest / cargo name patterns). */
export function rerunCommand(runner: string, junitSafe: string, py = "python"): string {
  const name = junitSafe.split(">").pop()?.trim().replace(/"/g, "") ?? junitSafe;
  if (runner === "vitest") return `npx vitest run -t "${name}"`;
  if (runner === "pytest") return `${py} -m pytest -k "${name.replace(/[^A-Za-z0-9_]+/g, " and ")}"`;
  if (runner === "cargo") return `cargo test ${name}`;
  return `bun test -t "${name}"`;
}

async function rerunOne(root: string, runner: string, testId: string, timeoutMs: number): Promise<number | null> {
  const p = Bun.spawn(shell(rerunCommand(runner, testId, pytestPython())), {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    ...ownGroup,
  });
  const timer = setTimeout(() => killTree(p.pid, "SIGKILL"), timeoutMs);
  try {
    await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return await p.exited;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Apply the policy to a failed suite run on `root` (candidate worktree). `reruns` defaults to 1
 * ("re-run once"); 0 disables (everything failing stays stable).
 */
export async function applyFlakyPolicy(
  root: string,
  run: TestRun,
  o: { reruns?: number; timeoutMs?: number } = {},
): Promise<FlakyReport> {
  const max = o.reruns ?? 1;
  const failed = run.tests.filter((t) => t.status === "failed");
  const flaky: FlakyOutcome[] = [];
  const stableFailures: string[] = [];
  if (max > 0) {
    for (const t of failed) {
      let code: number | null = null;
      for (let i = 0; i < max && code !== 0; i++)
        code = await rerunOne(root, run.runner ?? "bun", t.id, o.timeoutMs ?? 5 * 60_000);
      if (code === 0)
        flaky.push({ testId: t.id, flaky: true, rerunExitCode: 0, ...(t.message ? { message: t.message } : {}) });
      else stableFailures.push(t.id);
    }
  } else stableFailures.push(...failed.map((t) => t.id));
  const flakyIds = new Set(flaky.map((f) => f.testId));
  const effectiveRun: TestRun = {
    ...run,
    // Flaky-only failures do not block the merge; any stable failure (or a non-test failure) does.
    ok:
      run.ok ||
      (max > 0 &&
        failed.length > 0 &&
        stableFailures.length === 0 &&
        run.exitCode !== null &&
        failed.every((t) => flakyIds.has(t.id))),
    tests: run.tests.map((t) =>
      flakyIds.has(t.id)
        ? {
            ...t,
            status: "passed" as const,
            message: `flaky: failed then passed on re-run${t.message ? ` (was: ${t.message.slice(0, 160)})` : ""}`,
          }
        : t,
    ),
    failed: stableFailures.length,
  };
  return {
    flaky,
    stableFailures,
    fixTasks: flaky.map((f) => ({
      id: f.testId
        .replace(/[^A-Za-z0-9]+/g, "-")
        .toLowerCase()
        .slice(0, 24),
      title: `Fix flaky test: ${f.testId}`,
      lane: "qa",
      acceptance: [`${f.testId} passes 20/20 consecutive runs`, "no sleeps/retries added to mask timing"],
      estimate: "S" as const,
    })),
    effectiveRun,
  };
}
