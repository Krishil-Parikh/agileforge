// Tool contract. A tool result is split (pattern copied from pi-agent-core, vendor/pi/packages/agent/src/types.ts
// `AgentToolResult`): `content` goes to the model (short, cheap); `details` go to the UI only (full unified diffs,
// shell output), so diffs reach the TUI without costing tokens (TA §25.2).
import type { Sandbox, ShellExecutor } from "@agileforge/kernel";
import type { z } from "zod";

export interface ToolDetails {
  unifiedDiff?: string;
  path?: string;
  added?: number;
  removed?: number;
  exitCode?: number | null;
  handle?: string;
  tests?: TestCaseResult[];
  [k: string]: unknown;
}

export interface ToolResult {
  content: string;
  isError?: boolean;
  details?: ToolDetails;
}

export interface TestCaseResult {
  id: string;
  status: "passed" | "failed" | "skipped";
  durationMs?: number;
  message?: string;
}

export interface ToolContext {
  /** The agent's workspace (its git worktree). Relative paths resolve against it. */
  root: string;
  sandbox: Sandbox;
  /** The kernel's shell executor (P12-15); falls back to the sandbox directly when composed without a kernel. */
  shell?: ShellExecutor;
  agentId: string;
  taskId?: string;
  signal?: AbortSignal;
  /** Directory where oversized output is spilled. */
  spillDir: string;
  /** Streams partial output to the UI (tool.output events). */
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
  /** Extra write gate (leases, task scope); fs tools call it before writing. Return a reason to deny. */
  checkWrite?: (absPath: string) => string | undefined;
  /** Contract ledger bridge (worker → daemon). Absent = contract tools answer "not wired". */
  contracts?: ContractAccess;
  /** Integration mode bridge (P10-13): finish the stopped rebase in this worktree. Absent = not wired. */
  integration?: IntegrationAccess;
  /** Advisor bridge (P11-06): one advise-only consultation. Absent = not wired. */
  advisor?: AdvisorAccess;
  /** Ask the SME (P11-06): raises a custom_guidance approval and waits for the answer. Absent = not wired. */
  human?: HumanAccess;
  /** Tags handed out by `read` (hashline), keyed by absolute path. */
  seenTags?: Map<string, string>;
}

/** The daemon-side contract ledger as the worker sees it (P10-06). */
export interface ContractAccess {
  propose(o: {
    name: string;
    kind: string;
    spec: string;
    consumers: string[];
  }): Promise<{ id: string; version: number; status: string }>;
  latest(name: string): Promise<{ id: string; version: number; status: string; spec: string; kind: string } | null>;
  accept(id: string): Promise<{ status: string }>;
  reject(id: string, note: string): Promise<{ status: string; escalated: boolean }>;
  check(id: string): Promise<{ ok: boolean; detail: string }>;
}

/** The worktree's stopped rebase as the agent sees it (worker → daemon bridge; the daemon runs gitops). */
export interface IntegrationAccess {
  /** Refuses while conflict markers remain; otherwise stages and continues the rebase. */
  continue(): Promise<{ status: "rebased" | "conflicts" | "unresolved" | "not_integrating"; report: string }>;
}

export interface AdvisorAccess {
  consult(o: {
    topic: "debugging" | "architecture" | "security" | "performance";
    question: string;
    evidence: Array<{ kind: "error" | "test" | "diff" | "file" | "log" | "note" | "graph"; ref: string; text: string }>;
  }): Promise<{ ok: true; text: string; id: string } | { ok: false; reason: string }>;
}

export interface HumanAccess {
  ask(o: { question: string; options?: string[]; why?: string }): Promise<{ status: string; answer: string | null }>;
}

export interface Tool<A extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  args: A;
  /** Mutating tools are journaled as side effects and need write permission. */
  mutates: boolean;
  run(args: z.infer<A>, ctx: ToolContext): Promise<ToolResult>;
}

export const defineTool = <A extends z.ZodTypeAny>(t: Tool<A>): Tool<A> => t;

export class ToolError extends Error {}

/** Validates model-supplied args (applying defaults) and runs the tool. */
export async function invoke(tool: Tool, args: unknown, ctx: ToolContext): Promise<ToolResult> {
  const parsed = tool.args.safeParse(args ?? {});
  if (!parsed.success) {
    throw new ToolError(
      `invalid arguments for ${tool.name}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
    );
  }
  return tool.run(parsed.data, ctx);
}
