// Runs one agent: profile → tools + prompt middleware → harness loop, per assigned task (TA §9).
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  composeMiddleware,
  consultAdvisor,
  loadPresets,
  MemoryReader,
  type Mode,
  ModeController,
  memoryPackProvider,
  memoryTools,
  mountSkills,
  oracleGuard,
  PROFILES_DIR,
  type PresetDefinition,
  type Profile,
  planModeTools,
  skillsIndex,
  skillTools,
} from "@agileforge/agents";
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
import { MemoryRouter, privateMemoryRules } from "@agileforge/memory";
import { kindForTool, mergeRulesets, toRuleset } from "@agileforge/policy";
import { agentPolicy, type SandboxKind } from "@agileforge/sandbox";
import { TraceWriter } from "@agileforge/shared";
import { builtinTools, killJobsOf } from "@agileforge/tools";
import type { DaemonLink } from "./daemon-link.ts";
import { composeKernel } from "./kernel.ts";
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
  /** Starting mode (TA §10.4): `planning` for tasks that must be planned first (plan mode). */
  mode?: Mode;
  /**
   * What the agent is asked to do with the card. Default: implement, test and git_commit. Runs that must not
   * commit (contract sync review, P10-15) pass their own instructions.
   */
  instructions?: string;
}

export const IMPLEMENT_INSTRUCTIONS =
  "Implement this task now using your tools. Nothing happens unless you call a tool: " +
  "files are only written by write/edit, tests only run through run_tests, and work only counts once git_commit " +
  "succeeds. Do not describe changes you have not made. When git_commit has succeeded, reply with a short report.";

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
  /** Skill names mounted for this agent (TA §10.3); resolved against the skill roots + skills.lock. */
  skills?: string[];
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
    `Workspace: ${t.worktree}. Every command already starts there: use relative paths and never \`cd\` out of it.`,
    t.allowedPaths.length ? `Allowed paths (writes elsewhere are refused): ${t.allowedPaths.join(", ")}` : "",
    t.acceptance.length ? `Acceptance criteria:\n${t.acceptance.map((a) => `- ${a}`).join("\n")}` : "",
    t.reqIds.length ? `Requirements: ${t.reqIds.join(", ")}` : "",
    // Live run: the developer passed its own `sys.path.insert(0, '.')` runs while QA's plain `pytest …` failed twice,
    // and it hard-coded the SME's absolute dataset path into the app.
    ...(() => {
      const cmd = /^test_command:\s*["']?(.+?)["']?\s*$/m.exec(t.specYaml)?.[1];
      return cmd
        ? [
            `QA gate: \`${cmd}\` runs exactly as written from the workspace root, with no PYTHONPATH/NODE_PATH or`,
            "sys.path changes. Run it that same way and make it pass before you finish.",
          ]
        : [];
    })(),
    "Use repository-relative paths in code and tests, never absolute paths from this machine.",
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
  private memory: MemoryReader | null = null;
  private currentTask: TaskAssignment | null = null;

  /** Full tool/memory call traces for this agent: <project>/logs/trace/<day>-<agentId>.jsonl. */
  readonly tracer: TraceWriter;

  constructor(private readonly c: AgentConfig) {
    this.tracer = new TraceWriter(process.env.AF_TRACE_DIR ?? join(c.agentDir, "..", "..", "logs", "trace"), c.agentId);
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

  /** Other agents' ids and private folders (for router denials, policy rules and the sandbox). */
  private siblings(): Array<{ agentId: string; privateDir: string }> {
    const parent = dirname(this.c.agentDir);
    try {
      return readdirSync(parent)
        .filter((d) => d !== this.c.agentId)
        .map((d) => ({ agentId: d, privateDir: join(parent, d, "private") }));
    } catch {
      return [];
    }
  }

  private privateRules() {
    return privateMemoryRules(this.siblings());
  }

  private memoryFor(worktree: string): MemoryReader {
    this.memory?.close();
    const vault = join(this.c.repo, ".team-memory");
    this.memory = new MemoryReader({
      router: new MemoryRouter(
        { workspace: worktree, projectMemory: vault, privateDir: join(this.c.agentDir, "private") },
        this.c.agentId,
        [this.c.agentId, ...this.siblings().map((s) => s.agentId)],
      ),
      vaultDir: vault,
      memoryDb: join(this.c.agentDir, "..", "..", "project_memory.sqlite"),
      graphFile: join(vault, "graph", "graph.json"),
      embedder: { embed: async (texts) => this.c.llm.embed(texts) },
      propose: (prop) => this.c.link.propose(prop),
      datasetQuery: (d, sql) => this.c.link.datasetQuery(d, sql),
    });
    return this.memory;
  }

  /** The profile's kernel preset (P12-16); unknown / unset → every plugin. */
  private preset(): PresetDefinition | undefined {
    const id = this.c.profile.preset;
    if (!id) return undefined;
    return loadPresets([join(PROFILES_DIR, "presets"), join(dirname(this.c.profile.path), "presets")]).get(id);
  }

  abort(): void {
    this.current?.abort();
  }

  async runTask(t: TaskAssignment, progress: (s: string) => void, outer?: AbortSignal) {
    const ac = new AbortController();
    this.current = ac;
    outer?.addEventListener("abort", () => ac.abort());
    const p = this.c.profile;
    this.currentTask = t;
    const memory = this.memoryFor(t.worktree);
    // P12-15: sandbox + shell/PTY/LSP launchers composed through the kernel registry, per task (policy is per worktree).
    const kernel = composeKernel(
      this.c.sandboxKind ?? "none",
      agentPolicy({
        worktree: t.worktree,
        privateDir: join(this.c.agentDir, "private"),
        otherPrivateDirs: siblingPrivateDirs(this.c.agentDir),
      }),
      this.preset(),
    );
    const skills = mountSkills(this.c.skills ?? [], { repo: this.c.repo });
    // Same session, new mode: a `mode` entry plus agent.mode_changed, never a new session (TA §10.4).
    const modes = new ModeController(this.session, (e) =>
      this.c.link.event({ type: "agent.mode_changed", agentId: this.c.agentId, taskId: t.taskId, payload: e }),
    );
    const tools = [
      ...builtinTools(p.edit_strategy).pick(p.tools),
      ...memoryTools(memory).filter((x) => p.tools.includes(x.name)),
      ...skillTools(skills),
      ...(t.mode === "planning" || p.tools.includes("exit_plan_mode") ? planModeTools(modes) : []),
    ];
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
      skillsIndex: () => skillsIndex(skills),
      taskCard: () => taskCardText(t),
      memoryPack: memoryPackProvider(memory, () =>
        this.currentTask
          ? {
              taskId: this.currentTask.taskId,
              taskCard: taskCardText(this.currentTask),
              targets: [
                ...this.currentTask.allowedPaths.map((g) => g.replace(/\/?\*+.*$/, "")).filter(Boolean),
                this.currentTask.title,
              ],
            }
          : null,
      ),
    }))
      chain.use(m);
    const globs = t.allowedPaths.map((g) => new Bun.Glob(g));
    const relPath = (abs: string) => abs.slice(t.worktree.length + 1).replace(/\\/g, "/");
    // Each task attempt starts a fresh branch of the session tree. Without this the model sees its previous task's
    // final report and imitates it (observed live: it "reported" a commit it never made). Earlier branches stay in
    // the file; identity, private memory and the ledger are unchanged (TA §10.4).
    this.session.setLeaf(null);
    this.session.addMarker("task_start", { taskId: t.taskId });
    modes.set(t.mode ?? (p.mode as Mode), `task ${t.taskId}`);
    // A small local model often "answers" with prose and a code block instead of calling tools, and the turn ends
    // with nothing written (live run, qwen2.5-coder:7b: three attempts gone in 25 s). While nothing is committed,
    // nudge it back to the tools a couple of times, inside the same session so it keeps its context.
    let nudges = 0;
    const MAX_NUDGES = 2;
    const committed = () => {
      const r = Bun.spawnSync(["git", "rev-list", "--count", "integrated..HEAD"], { cwd: t.worktree });
      return r.exitCode !== 0 || Number(r.stdout.toString().trim()) > 0;
    };
    const getFollowUpMessages = () => {
      if (p.role === "verifier" || t.mode === "integration" || nudges >= MAX_NUDGES || committed()) return [];
      nudges++;
      return [
        {
          role: "user" as const,
          content: [
            {
              type: "text" as const,
              text:
                "You stopped, but nothing is written or committed yet: text in your reply does not change any file. " +
                "Do the work now through the tools, one call at a time: `write` or `edit` the files, `run_tests`, " +
                "then `git_commit`. Reply with a tool call, not an explanation.",
            },
          ],
        },
      ];
    };
    const loop = new AgentLoop({
      getFollowUpMessages,
      tracer: this.tracer,
      llm: this.c.llm,
      session: this.session,
      ledger: this.ledger,
      tools,
      chain,
      queue: this.queue,
      hooks: {
        beforeTool: [
          allowList(allowed),
          // QA oracle protection (P9-08): dropping/altering existing assertions asks the human, and
          // autoApprove must not silence it — the guard sits before permissionHook on purpose.
          ...(p.role === "qa"
            ? [
                oracleGuard((rel) => {
                  try {
                    return readFileSync(join(t.worktree, rel), "utf8");
                  } catch {
                    return null;
                  }
                }),
              ]
            : []),
          permissionHook(p.permissions, {
            extraRules: this.privateRules(),
            autoApprove: this.c.autoApprove ?? false,
            mode: () => this.session.currentMode(),
            scope: {
              root: t.worktree,
              own: [this.c.agentDir],
              readable: skills.skills.map((s) => s.baseDir),
              mainCheckout: this.c.repo,
            },
          }),
        ],
      },
      sink: (ev) => this.c.link.event(ev),
      ask: (reason, call) =>
        this.c.link.ask(
          kindForTool(call.tool, (call.args ?? {}) as Record<string, unknown>),
          `${this.c.agentId} wants to run: ${reason}`,
          {
            tool: call.tool,
            args: call.args as Record<string, unknown>,
            taskId: t.taskId,
          },
        ),
      toolContext: {
        root: t.worktree,
        sandbox: kernel.get("sandbox"),
        shell: kernel.get("shell"),
        agentId: this.c.agentId,
        taskId: t.taskId,
        spillDir: join(this.c.agentDir, "spill"),
        seenTags: new Map(),
        // Contract tools bridge to the daemon ledger (P10-06).
        contracts: {
          propose: (o) => this.c.link.contracts("propose", o),
          latest: (name) => this.c.link.contracts("latest", { name }),
          accept: (id) => this.c.link.contracts("accept", { id, agentId: this.c.agentId }),
          reject: (id, note) => this.c.link.contracts("reject", { id, note, agentId: this.c.agentId }),
          check: (id) => this.c.link.contracts("check", { id, root: t.worktree }),
        },
        // P11-06: advise-only consultations (daemon-budgeted) and questions to the SME.
        advisor: {
          consult: (o) =>
            consultAdvisor({
              llm: this.c.llm,
              projectId: this.c.projectId,
              agentId: this.c.agentId,
              topic: o.topic,
              pack: { question: o.question, taskId: t.taskId, items: o.evidence },
              ledger: {
                admit: (a) => this.c.link.advisor("admit", a),
                record: (rec) => this.c.link.advisor("record", rec),
              },
            }).then((r) => (r.ok ? { ok: true as const, text: r.text, id: r.id } : r)),
        },
        human: {
          ask: (o) =>
            this.c.link.askHuman(`${this.c.agentId} on ${t.taskId}: ${o.question.slice(0, 120)}`, {
              why: o.why || o.question,
              ...(o.options?.length ? { options: o.options.map((x, i) => ({ id: `o${i + 1}`, label: x })) } : {}),
              taskId: t.taskId,
            }),
        },
        // Integration mode (P10-13): the daemon finishes the rebase it left stopped in this agent's worktree.
        integration: { continue: () => this.c.link.integration("continue") },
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
      return await loop.run([userText(`${taskCardText(t)}\n\n${t.instructions ?? IMPLEMENT_INSTRUCTIONS}`)], ac.signal);
    } finally {
      await killJobsOf(this.c.agentId);
      this.session.addMarker("task_end", { taskId: t.taskId });
      await this.c.link.flush();
      this.current = null;
      kernel.dispose();
    }
  }
}
