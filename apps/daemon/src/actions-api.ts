// On-demand actions behind DESIGN §5.2 commands that had no endpoint (plan P12-05): /standup now, /qa run, /verify,
// /agent mode. Each is a thin trigger over existing machinery — the sprint runner's standup rule, the QA suite runner,
// the verifier in report-only mode, and steering. Owner: apps/daemon.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { addWorktree, gitRaw, INTEGRATED, tryRevParse, worktreeDir } from "@agileforge/gitops";
import type { LLMClient } from "@agileforge/llm";
import {
  type ProjectHub,
  type ProjectRuntime,
  readProjectInput,
  verifyingRunner,
  writeProjectInput,
} from "@agileforge/orchestrator";
import { runSuite } from "@agileforge/qa";
import { NotFoundError, newId } from "@agileforge/shared";
import type { HttpRouter } from "./http.ts";
import { fail, json } from "./http.ts";

export interface ActionsDeps {
  hub: ProjectHub;
  llm: LLMClient;
  nudge: (rt: ProjectRuntime) => void;
  steer: (projectId: string, agentId: string, text: string) => Promise<boolean>;
}

export const MODES = ["planning", "development", "debugging", "review", "integration", "tool_failure", "meeting"];

export function actionsRoutes(r: HttpRouter, deps: ActionsDeps): void {
  r.post("/projects/:id/standup", (_q, p) => {
    const rt = deps.hub.get(p.id!);
    if (rt.project.phase !== "sprint_active") return fail(409, "conflict", "standups run during an active sprint");
    // Mark one due now; the sprint runner's standup rule (k merges / t minutes) picks it up on the nudge.
    const last = readProjectInput<{ at: number; merges: number; number: number } | null>(rt, "standup_state", null);
    writeProjectInput(rt, "standup_state", { at: 0, merges: -1_000, number: last?.number ?? 0 });
    deps.nudge(rt);
    return json({ requested: true });
  });

  r.post("/projects/:id/qa/run", async (_q, p) => {
    const rt = deps.hub.get(p.id!);
    const repo = rt.project.repo_path;
    const sha = tryRevParse(repo, INTEGRATED);
    if (!sha) return fail(409, "conflict", "nothing integrated yet");
    const wt = addWorktree(repo, worktreeDir(repo, "qa-run"), "af/qa-run", sha).path;
    gitRaw(wt, ["reset", "-q", "--hard", sha]);
    const runId = newId("qa");
    rt.tx(() => rt.emit({ type: "qa.run_started", payload: { runId, target: `integrated@${sha.slice(0, 7)}` } }));
    const run = await runSuite(wt);
    rt.tx(() => {
      for (const t of run.tests.slice(0, 500))
        rt.emit({
          type: "qa.test_result",
          payload: { runId, testId: t.id, status: t.status, ...(t.message ? { message: t.message } : {}) },
        });
      rt.emit({
        type: "qa.run_completed",
        payload: {
          runId,
          target: `integrated@${sha.slice(0, 7)}`,
          passed: run.passed,
          failed: run.failed,
          durationMs: run.durationMs,
        },
      });
    });
    rmSync(join(wt, ".pytest_cache"), { recursive: true, force: true });
    return json({ runId, passed: run.passed, failed: run.failed, ok: run.ok, runner: run.runner });
  });

  r.post("/projects/:id/verify", async (_q, p) => {
    const rt = deps.hub.get(p.id!);
    const out = await verifyingRunner({ llm: deps.llm, reportOnly: true }).run({
      rt,
      signal: new AbortController().signal,
    });
    return json({ detail: out.detail ?? "", verification: readProjectInput(rt, "verification", null) });
  });

  r.post("/projects/:id/agents/:aid/mode", async (req, p) => {
    const rt = deps.hub.get(p.id!);
    if (!rt.repos.agents.get(p.aid!)) throw new NotFoundError("agent", p.aid!);
    const { mode } = (await req.json().catch(() => ({}))) as { mode?: string };
    if (!mode || !MODES.includes(mode)) return fail(400, "bad_request", `mode must be one of ${MODES.join(", ")}`);
    // The worker owns its mode controller; the SME's switch arrives as steering at the next turn boundary.
    const ok = await deps.steer(
      rt.id,
      p.aid!,
      `[SME] Switch to ${mode.toUpperCase()} mode now and follow that mode's rules.`,
    );
    return json({ requested: ok, mode });
  });
}
