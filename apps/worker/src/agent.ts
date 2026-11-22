// Runs one agent: profile → tools + prompt middleware → harness loop, per assigned task (TA §9).
import { mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { composeMiddleware, type Profile } from "@agileforge/agents";
import {
  AgentLoop,
  allowList,
  Ledger,
  MessageQueue,
  MiddlewareChain,
  patchToolCalls,
  Session,
  userText,
} from "@agileforge/harness";
import type { LLMClient, Profile as LLMProfile } from "@agileforge/llm";
import { agentPolicy, createSandbox, type SandboxKind } from "@agileforge/sandbox";
import { builtinTools, killJobsOf } from "@agileforge/tools";
import type { DaemonLink } from "./daemon-link.ts";
import { PauseGate } from "./pause.ts";
import { permissionHook } from "./permissions.ts";

export interface TaskAssignment {
  taskId: string;
  title: string;
  specYaml: string;
  worktree: string;
  branch: string;
  allowedPaths: string[];
  acceptance: string[];
  reqIds: string[];
}

export interface AgentConfig {
  projectId: string;
  projectName: string;
  agentId: string;
  displayName: string;
  profile: Profile;
  agentDir: string;
  repo: string;
  llm: LLMClient;
  link: DaemonLink;
  autoApprove?: boolean;
  /** Chosen once at worker start (srt → docker → none). */
  sandboxKind?: SandboxKind;
}

/** Other agents' private folders: never readable from this agent's sandbox (TA §13.2). */
export function siblingPrivateDirs(agentDir: string): string[] {
  const parent = dirname(agentDir);
  try {
    return readdirSync(parent)
      .map((d) => join(parent, d))
      .filter((d) => d !== agentDir)
      .map((d) => join(d, "private"));
  } catch {
    return [];
  }
}

export const taskCardText = (t: TaskAssignment) =>
  [
    `Current task: ${t.taskId} — ${t.title}`,
    `Branch: ${t.branch} (your worktree is the workspace root)`,
    t.allowedPaths.length ? `Allowed paths (writes elsewhere are refused): ${t.allowedPaths.join(", ")}` : "",
    t.acceptance.length ? `Acceptance criteria:\n${t.acceptance.map((a) => `- ${a}`).join("\n")}` : "",
    t.reqIds.length ? `Requirements: ${t.reqIds.join(", ")}` : "",
    "Full task card:",
    t.specYaml.trim(),
  ]
    .filter(Boolean)
    .join("\n");

export class AgentRuntime {
  readonly queue = new MessageQueue();
  readonly pause = new PauseGate();
  readonly session: Session;
  readonly ledger: Ledger;
  private current: AbortController | null = null;

  constructor(private readonly c: AgentConfig) {
    mkdirSync(join(c.agentDir, "private"), { recursive: true });
    this.session = Session.open(join(c.agentDir, "session.jsonl"), c.agentId);
    this.ledger = new Ledger(join(c.agentDir, "ledger.jsonl"), (r) => void c.link.ledger(r));
  }

  /** Crash recovery: anything left IN_FLIGHT by a previous process is OUTCOME_UNKNOWN (TA §9.4). */
  reconcile(): number {
    const unknown = this.ledger.reconcile();
    for (const r of unknown)
      this.c.link.event({ type: "tool.outcome_unknown", payload: { callId: r.callId, tool: r.tool } });
    return unknown.length;
  }

  abort(): void {
    this.current?.abort();
  }

  async runTask(t: TaskAssignment, progress: (s: string) => void, outer?: AbortSignal) {
    const ac = new AbortController();
    this.current = ac;
    outer?.addEventListener("abort", () => ac.abort());
    const p = this.c.profile;
    const tools = builtinTools(p.edit_strategy).pick(p.tools);
    const allowed = new Set(tools.map((x) => x.name));
    const chain = new MiddlewareChain().use(patchToolCalls);
    for (const m of composeMiddleware({
      profile: p,
      repo: t.worktree,
      vars: {
        "agent.display_name": this.c.displayName,
        "agent.id": this.c.agentId,
        "project.name": this.c.projectName,
      },
      taskCard: () => taskCardText(t),
    }))
      chain.use(m);
    const globs = t.allowedPaths.map((g) => new Bun.Glob(g));
    const relPath = (abs: string) => abs.slice(t.worktree.length + 1).replace(/\\/g, "/");
    // Each task attempt starts a fresh branch of the session tree. Without this the model sees its previous task's
    // final report and imitates it (observed live: it "reported" a commit it never made). Earlier branches stay in
    // the file; identity, private memory and the ledger are unchanged (TA §10.4).
    this.session.setLeaf(null);
    this.session.addMarker("task_start", { taskId: t.taskId });
    const loop = new AgentLoop({
      llm: this.c.llm,
      session: this.session,
      ledger: this.ledger,
      tools,
      chain,
      queue: this.queue,
      hooks: {
        beforeTool: [
          allowList(allowed),
          permissionHook(p.permissions, {
            autoApprove: this.c.autoApprove ?? false,
            mode: () => this.session.currentMode(),
          }),
        ],
      },
      sink: (ev) => this.c.link.event(ev),
      ask: (reason, call) =>
        this.c.link.ask("privileged_shell", `${this.c.agentId} wants to run: ${reason}`, {
          tool: call.tool,
          args: call.args as Record<string, unknown>,
          taskId: t.taskId,
        }),
      toolContext: {
        root: t.worktree,
        sandbox: createSandbox(
          this.c.sandboxKind ?? "none",
          agentPolicy({
            worktree: t.worktree,
            privateDir: join(this.c.agentDir, "private"),
            otherPrivateDirs: siblingPrivateDirs(this.c.agentDir),
          }),
        ),
        agentId: this.c.agentId,
        taskId: t.taskId,
        spillDir: join(this.c.agentDir, "spill"),
        seenTags: new Map(),
        checkWrite: (abs) =>
          globs.length && !globs.some((g) => g.match(relPath(abs)))
            ? `${relPath(abs)} is outside this task's allowed paths`
            : undefined,
      },
      profile: p.model_profile as LLMProfile,
      attribution: { projectId: this.c.projectId, agentId: this.c.agentId, taskId: t.taskId },
      maxTurns: p.max_turns_per_task,
      gate: () => this.pause.wait(),
    });
    progress(`started ${t.taskId}`);
    try {
      return await loop.run(
        [
          userText(
            `${taskCardText(t)}\n\nImplement this task now using your tools. Nothing happens unless you call a tool: ` +
              "files are only written by write/edit, tests only run through run_tests, and work only counts once git_commit " +
              "succeeds. Do not describe changes you have not made. When git_commit has succeeded, reply with a short report.",
          ),
        ],
        ac.signal,
      );
    } finally {
      await killJobsOf(this.c.agentId);
      this.session.addMarker("task_end", { taskId: t.taskId });
      await this.c.link.flush();
      this.current = null;
    }
  }
}
