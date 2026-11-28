// Loop detector inside the agent loop (plan P11-09; TA §20.2 "Loop: same tool + same args 3× in 10 turns, or same
// error text 3×"). Adapted from can1357/oh-my-pi@2843591798:packages/ai/src/utils/tool-call-loop-guard.ts —
// canonicalizeToolCallValue (sorted keys, intent fields dropped), summarizeText and the turn-hash / exempt-tool
// rules are kept; counting changed from "consecutive identical turns" to the TA's "N identical calls within the last
// W turns", and a same-error counter was added. Detections go to the supervisor (supervisor.alert), whose action
// ladder decides what happens (debugging mode → advisor → human).
const INTENT_FIELD = "intent";
const LEGACY_INTENT_FIELD = "__intent";
const RESULT_SUMMARY_LIMIT = 200;
const ARGUMENT_SUMMARY_LIMIT = 400;

function canonicalizeToolCallValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalizeToolCallValue(item));
  if (!value || typeof value !== "object") return value;
  const input = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    if (key === INTENT_FIELD || key === LEGACY_INTENT_FIELD) continue;
    output[key] = canonicalizeToolCallValue(input[key]);
  }
  return output;
}

function summarizeText(text: string, limit: number): string {
  let summary = text.replace(/\s+/g, " ").trim();
  if (summary.length > limit) summary = `${summary.slice(0, limit)}…`;
  return summary;
}

export interface LoopGuardOptions {
  /** Identical calls that make a loop (default 3). */
  threshold?: number;
  /** Turns the identical calls must fall within (default 10). */
  window?: number;
  /** Tools that legitimately repeat (polling a background job). */
  exemptTools?: readonly string[];
  /** Tools that change files: a turn using one starts a fresh count (re-reading or re-testing after an edit is
   * progress, not a loop — the upstream guard likewise resets on any different turn). */
  resetTools?: readonly string[];
}

export type LoopDetection =
  | { kind: "repeated_tool_call"; toolName: string; count: number; argumentsSummary: string; resultSummary: string }
  | { kind: "repeated_error"; toolName: string; count: number; error: string };

export class LoopGuard {
  readonly #threshold: number;
  readonly #window: number;
  readonly #exempt: ReadonlySet<string>;
  readonly #reset: ReadonlySet<string>;
  #turn = 0;
  readonly #calls: Array<{ turn: number; hash: string }> = [];
  readonly #errors = new Map<string, number>();
  readonly #reported = new Set<string>();

  constructor(o: LoopGuardOptions = {}) {
    this.#threshold = Math.max(2, Math.trunc(o.threshold ?? 3));
    this.#window = Math.max(this.#threshold, Math.trunc(o.window ?? 10));
    this.#exempt = new Set(o.exemptTools ?? ["shell_status"]);
    this.#reset = new Set(o.resetTools ?? ["write", "replace", "hashline", "edit", "apply_patch"]);
  }

  /** One completed turn: its calls and their results. Returns a detection the first time a pattern trips. */
  recordTurn(
    calls: ReadonlyArray<{ name: string; args: unknown; id: string }>,
    results: ReadonlyArray<{ callId: string; content: string; isError?: boolean }>,
  ): LoopDetection | null {
    this.#turn++;
    // Live run: an edit → run_tests → edit → run_tests cycle (3 passed · 1 failed, then fixing) was flagged as a
    // loop and escalated to the human. Files changed, so earlier identical calls no longer count.
    if (calls.some((c) => this.#reset.has(c.name))) this.#calls.length = 0;
    const live = calls.filter((c) => !this.#exempt.has(c.name) && !this.#reset.has(c.name));
    for (const c of live)
      this.#calls.push({ turn: this.#turn, hash: JSON.stringify([c.name, canonicalizeToolCallValue(c.args)]) });
    while (this.#calls.length && this.#calls[0]!.turn <= this.#turn - this.#window) this.#calls.shift();

    for (const c of live) {
      const hash = JSON.stringify([c.name, canonicalizeToolCallValue(c.args)]);
      const count = this.#calls.filter((x) => x.hash === hash).length;
      if (count >= this.#threshold && !this.#reported.has(`call:${hash}:${count}`)) {
        this.#reported.add(`call:${hash}:${count}`);
        const res = results.find((r) => r.callId === c.id);
        return {
          kind: "repeated_tool_call",
          toolName: c.name,
          count,
          argumentsSummary: summarizeText(JSON.stringify(canonicalizeToolCallValue(c.args)), ARGUMENT_SUMMARY_LIMIT),
          resultSummary: summarizeText(res?.content ?? "", RESULT_SUMMARY_LIMIT),
        };
      }
    }
    for (const r of results) {
      if (!r.isError) continue;
      // Same error text: digits and paths vary between attempts (line numbers, tmp dirs) — fold them.
      const key = summarizeText(r.content, RESULT_SUMMARY_LIMIT).replace(/\d+/g, "#").toLowerCase();
      const n = (this.#errors.get(key) ?? 0) + 1;
      this.#errors.set(key, n);
      if (n >= this.#threshold && !this.#reported.has(`err:${key}:${n}`)) {
        this.#reported.add(`err:${key}:${n}`);
        const tool = calls.find((c) => c.id === r.callId)?.name ?? "?";
        return {
          kind: "repeated_error",
          toolName: tool,
          count: n,
          error: summarizeText(r.content, RESULT_SUMMARY_LIMIT),
        };
      }
    }
    return null;
  }
}
