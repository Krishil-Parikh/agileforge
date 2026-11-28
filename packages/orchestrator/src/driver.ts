// Lifecycle driver (TA §11): runs the current phase's runner, applies the transition it returns, takes the
// 📍 checkpoint for the new phase, and repeats until a runner waits (no `next`), the project is paused, or no
// runner is registered for the phase yet. Runners are idempotent, so after a crash `advance` simply resumes.
import type { ProjectPhase } from "@agileforge/store";
import { takeCheckpoint } from "./checkpoint-service.ts";
import { isPaused } from "./control.ts";
import type { ProjectRuntime } from "./hub.ts";
import { type PhaseRunner, transition } from "./lifecycle.ts";
import { type PreflightOptions, runPreflight } from "./preflight.ts";
import { ensureRepo } from "./single-task.ts";

/** Delay before honouring a nudge that arrived mid-run. */
export const RERUN_DELAY_MS = 50;
/** A phase that throws is retried after this long, up to MAX_PHASE_FAILURES times in a row, then waits for the SME. */
export const FAILURE_RETRY_MS = 30_000;
export const MAX_PHASE_FAILURES = 3;

export class LifecycleDriver {
  private runners = new Map<ProjectPhase, PhaseRunner>();
  private active = new Map<string, Promise<ProjectPhase>>();
  /** Projects nudged while a run was in flight: run once more when it ends, so the nudge is not lost. */
  private again = new Set<string>();
  /** Consecutive failures of the current phase, per project. */
  private failures = new Map<string, { phase: ProjectPhase; count: number }>();

  constructor(private readonly o: { retryMs?: number; log?: (msg: string) => void } = {}) {}

  register(...rs: PhaseRunner[]): this {
    for (const r of rs) this.runners.set(r.phase, r);
    return this;
  }

  has(phase: ProjectPhase): boolean {
    return this.runners.has(phase);
  }

  /** Advance `rt` as far as registered runners allow. Concurrent calls for one project share a single run. */
  advance(rt: ProjectRuntime, signal: AbortSignal = new AbortController().signal): Promise<ProjectPhase> {
    const cur = this.active.get(rt.id);
    if (cur) {
      this.again.add(rt.id);
      return cur;
    }
    // Start the loop after `active` is set: a runner that nudges synchronously from inside its run must be seen
    // as "mid-run" (re-run later), not start a second, nested loop.
    const run = Promise.resolve()
      .then(() => this.loop(rt, signal))
      .finally(() => {
        this.active.delete(rt.id);
        // Re-run on a timer tick, never a microtask: a runner whose round needs no real I/O (fake providers, quick
        // ticks) must not be able to starve the HTTP server and timers by nudging itself.
        if (this.again.delete(rt.id) && !signal.aborted)
          setTimeout(() => void this.advance(rt, signal).catch(() => undefined), RERUN_DELAY_MS);
      });
    this.active.set(rt.id, run);
    return run;
  }

  private async loop(rt: ProjectRuntime, signal: AbortSignal): Promise<ProjectPhase> {
    for (let i = 0; i < 32 && !signal.aborted && !isPaused(rt); i++) {
      const runner = this.runners.get(rt.project.phase);
      if (!runner) break;
      const phase = rt.project.phase;
      let out: Awaited<ReturnType<PhaseRunner["run"]>>;
      try {
        out = await runner.run({ rt, signal });
      } catch (e) {
        // Live run: the docs phase threw (a PRD with shifted heading levels failed validation twice); callers
        // swallowed the rejection and the project sat in docs_draft with nothing running and nothing on screen.
        const message = e instanceof Error ? e.message : String(e);
        const prev = this.failures.get(rt.id);
        const count = prev?.phase === phase ? prev.count + 1 : 1;
        this.failures.set(rt.id, { phase, count });
        const retry = count < MAX_PHASE_FAILURES && !signal.aborted;
        this.o.log?.(`lifecycle ${rt.id} ${phase} failed (${count}/${MAX_PHASE_FAILURES}): ${message}`);
        rt.emit({
          type: "project.error",
          payload: { phase, message: message.slice(0, 500), attempt: count, willRetry: retry },
        });
        if (retry)
          setTimeout(
            () => void this.advance(rt, signal).catch(() => undefined),
            this.o.retryMs ?? FAILURE_RETRY_MS,
          ).unref?.();
        else
          rt.emit({
            type: "project.waiting",
            payload: {
              reason: `the ${phase} phase failed ${count} times: ${message.slice(0, 160)}`,
              hint: `fix the cause, then run: virtualpod resume ${rt.project.name}`,
            },
          });
        throw e;
      }
      this.failures.delete(rt.id);
      if (!out.next || signal.aborted) break;
      const ck = transition(rt, out.next);
      if (ck) await takeCheckpoint(rt, ck.kind, ck.label).catch(() => undefined);
    }
    return rt.project.phase;
  }
}

/** initializing → preflight: normalise the repository (TA §12.2) so the project_start checkpoint has a repo. */
export const initializingRunner: PhaseRunner = {
  phase: "initializing",
  run: async ({ rt }) => {
    ensureRepo(rt);
    return { next: "preflight" };
  },
};

/** preflight → ingesting once nothing is pending (an env_install approval left undecided keeps us here). */
export function preflightRunner(opts: PreflightOptions = {}): PhaseRunner {
  return {
    phase: "preflight",
    async run({ rt, signal }) {
      const r = await runPreflight(rt, { ...opts, signal });
      return r.pending.length ? { detail: `waiting on ${r.pending.join(", ")}` } : { next: "ingesting" };
    },
  };
}
