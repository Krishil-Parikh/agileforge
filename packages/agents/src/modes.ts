// Identity vs mode (TA §10.4, plan P8-04/P8-05). An agent's identity and session never change; its mode does.
// A mode change appends a `mode` entry to the same session tree and emits `agent.mode_changed` — no new session,
// so the agent keeps everything it knew. The mode fragment sits in the volatile suffix (slot 41), so switching
// mode never invalidates the cached prefix.
//
// Plan mode follows deepseek-harness packages/plan/plan-mode (pattern, not code — its runtime is cordis-based):
// while in `planning`, the plan guidance section is part of every request; `exit_plan_mode(plan)` takes a markdown
// plan that starts with a `#` heading, sends it for review and, on approval, leaves plan mode. Sandbox and
// permission policy are enforced independently and never read plan state. Upstream reviews with the human; here
// the reviewer is pluggable (auto-accept for developers, Scrum Master/human for risky tasks).
import { defineTool, type Tool, ToolError } from "@agileforge/tools";
import { z } from "zod";

export const MODES = [
  "meeting",
  "planning",
  "development",
  "debugging",
  "tool_failure",
  "review",
  "integration",
] as const;
export type Mode = (typeof MODES)[number];
export const isMode = (m: string): m is Mode => (MODES as readonly string[]).includes(m);

export interface ModeSession {
  currentMode(fallback?: string): string;
  addMode(mode: string, from: string): unknown;
  addMarker?(label: string, data?: Record<string, unknown>): unknown;
}

export type ModeChanged = (ev: { from: string; to: string; reason?: string }) => void;

export class ModeController {
  constructor(
    private readonly session: ModeSession,
    private readonly onChange: ModeChanged = () => undefined,
  ) {}

  get current(): string {
    return this.session.currentMode();
  }

  /** Switches mode in place. Returns false when already in that mode (no entry, no event). */
  set(to: Mode, reason?: string): boolean {
    const from = this.current;
    if (from === to) return false;
    this.session.addMode(to, from);
    this.onChange({ from, to, ...(reason ? { reason } : {}) });
    return true;
  }
}

export const EXIT_PLAN_MODE = "exit_plan_mode";

export type PlanReview = (plan: string) => Promise<{ approved: boolean; feedback?: string }>;

const firstHeading = (plan: string) => /^#{1,6}\s+(.+?)\s*$/m.exec(plan)?.[1];

/** `exit_plan_mode` — admitted always, valid only while in planning (as upstream: admission outlives the mode). */
export function planModeTools(modes: ModeController, review: PlanReview = async () => ({ approved: true })): Tool[] {
  return [
    defineTool({
      name: EXIT_PLAN_MODE,
      description:
        "Use only in planning mode. Submit your complete plan (markdown starting with a # heading) for review. If approved you return to development mode and carry it out; otherwise revise using the feedback and submit again.",
      args: z.object({ plan: z.string() }),
      mutates: false,
      async run(x) {
        if (modes.current !== "planning") throw new ToolError(`${EXIT_PLAN_MODE} is only available in planning mode`);
        if (!/^#\s+\S/.test(x.plan.trim()))
          throw new ToolError(`${EXIT_PLAN_MODE} requires a non-empty markdown plan starting with a # heading`);
        const r = await review(x.plan);
        const title = firstHeading(x.plan) ?? "plan";
        if (!r.approved)
          return {
            content: `Plan "${title}" was sent back; you are still in planning mode.${r.feedback ? `\nFeedback: ${r.feedback}` : ""}`,
            details: { approved: false },
          };
        modes.set("development", `plan approved: ${title}`);
        return {
          content: `Plan "${title}" approved; planning mode exited. Carry out the plan starting with your next step.`,
          details: { approved: true, plan: x.plan },
        };
      },
    }),
  ];
}
