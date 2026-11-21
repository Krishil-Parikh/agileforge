// Lifecycle hooks (Claude Code pattern, re-implemented): zero-token enforcement of leases, scope and memory rules.
import type { ToolResult } from "@agileforge/tools";

export type HookDecision = { action: "allow" } | { action: "deny"; reason: string } | { action: "ask"; reason: string };

export interface ToolCallInfo {
  callId: string;
  tool: string;
  args: unknown;
  mutates: boolean;
}

export interface Hooks {
  /** Policy + lease + scope + role allow-list. First non-allow decision wins. */
  beforeTool?: Array<(c: ToolCallInfo) => HookDecision | Promise<HookDecision>>;
  afterTool?: Array<(c: ToolCallInfo, r: ToolResult, durationMs: number) => void | Promise<void>>;
  beforeCompaction?: Array<() => void | Promise<void>>;
  onStop?: Array<(reason: string) => void | Promise<void>>;
}

export async function runBeforeTool(h: Hooks, c: ToolCallInfo): Promise<HookDecision> {
  for (const f of h.beforeTool ?? []) {
    const d = await f(c);
    if (d.action !== "allow") return d;
  }
  return { action: "allow" };
}

export async function runAfterTool(h: Hooks, c: ToolCallInfo, r: ToolResult, ms: number): Promise<void> {
  for (const f of h.afterTool ?? []) await f(c, r, ms);
}

/** Role allow-list hook. */
export const allowList =
  (names: Set<string>) =>
  (c: ToolCallInfo): HookDecision =>
    names.has(c.tool)
      ? { action: "allow" }
      : { action: "deny", reason: `tool ${c.tool} is not available to this role` };
