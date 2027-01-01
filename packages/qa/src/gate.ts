// Candidate QA gate (plan P9-07; TA §19.1): on the `af/qa/candidate-NNNN` worktree run the FULL suite, the
// acceptance checks (each REQ maps to a test id that must exist and pass), and the contract checks (each
// agreed contract carries its own verification command). Structured results; the integrator turns them into
// qa.* events. qa imports only gitops/shared (TA §6.3) — no events, no orchestrator.
import { killTree, ownGroup, shellArgv } from "@agileforge/shared";
import { runSuite, type TestCase, type TestRun } from "./runner.ts";

export interface AcceptanceCheck {
  reqId: string;
  /** Test id (as reported by the JUnit parse, e.g. "suite > name") that proves the requirement. */
  testId: string;
}

export interface ContractCheck {
  name: string;
  /** Command run at the candidate root; exit 0 = contract holds. */
  command: string;
}

export interface QaResult {
  kind: "suite" | "acceptance" | "contract";
  name: string;
  ok: boolean;
  detail?: string;
}

export interface CandidateReport {
  ok: boolean;
  run: TestRun;
  results: QaResult[];
  /** Compact failure list for events and the QA screen. */
  failing: string[];
}

async function runCheck(root: string, command: string, timeoutMs: number): Promise<{ ok: boolean; output: string }> {
  const p = Bun.spawn(shellArgv(command), {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    ...ownGroup,
  });
  const timer = setTimeout(() => killTree(p.pid, "SIGKILL"), timeoutMs);
  try {
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    const code = await p.exited;
    return { ok: code === 0, output: `${out}\n${err}`.slice(-4000) };
  } finally {
    clearTimeout(timer);
  }
}

/** Exact id or `classname > name` suffix match — acceptance ids survive test-file renames. */
export function findTest(tests: TestCase[], id: string): TestCase | undefined {
  return tests.find((t) => t.id === id || t.id.endsWith(`> ${id}`) || t.id.endsWith(id));
}

export async function runCandidateQa(
  root: string,
  o: {
    override?: string;
    timeoutMs?: number;
    acceptance?: AcceptanceCheck[];
    contracts?: ContractCheck[];
    signal?: AbortSignal;
  } = {},
): Promise<CandidateReport> {
  const timeout = o.timeoutMs ?? 20 * 60_000;
  const run = await runSuite(root, {
    ...(o.override ? { override: o.override } : {}),
    ...(o.signal ? { signal: o.signal } : {}),
    timeoutMs: timeout,
  });
  const results: QaResult[] = [
    { kind: "suite", name: run.runner ?? "none", ok: run.ok, detail: run.ok ? undefined : `exit ${run.exitCode}` },
  ];
  for (const a of o.acceptance ?? []) {
    const t = findTest(run.tests, a.testId);
    results.push(
      t
        ? {
            kind: "acceptance",
            name: `${a.reqId} → ${a.testId}`,
            ok: t.status === "passed",
            ...(t.message ? { detail: t.message } : {}),
          }
        : { kind: "acceptance", name: `${a.reqId} → ${a.testId}`, ok: false, detail: "test not found in the run" },
    );
  }
  for (const c of o.contracts ?? []) {
    const r = await runCheck(root, c.command, Math.min(timeout, 5 * 60_000));
    results.push({ kind: "contract", name: c.name, ok: r.ok, ...(r.ok ? {} : { detail: r.output.slice(-400) }) });
  }
  const failing = results.filter((r) => !r.ok).map((r) => `${r.kind}:${r.name}`);
  return { ok: results.every((r) => r.ok), run, results, failing };
}
