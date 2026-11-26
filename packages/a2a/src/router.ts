// The daemon A2A router (plan P10-08; TA §18.1–18.4): agents never talk directly — every team message goes
// through here. The router records each message into `a2a_tasks` (one row per conversation, `contextId`
// scoped), enforces the who-may-talk-to-whom matrix, stops delivery while the project is paused, caps an
// agent at 20 messages per task (chatty pairs get flagged), and spills >2k-token bodies into project-memory
// artifacts that are referenced instead of repeated. All dependencies are injected: the a2a package may not
// import store/events (§6.3 — it only ships @a2a-js types + this transport-agnostic logic).
import { type TeamMessage, TeamMessageSchema, toWireMessage } from "./envelope.ts";

export type Role = "sm" | "architect" | "dev" | "qa" | "verifier" | "advisor" | "human";

/** §18.4 matrix: rows = from, columns = to. true = may message. */
const MATRIX: Record<Role, Role[]> = {
  sm: ["architect", "dev", "qa", "verifier", "advisor", "human"],
  architect: ["sm", "dev", "qa", "advisor", "human"], // never verifier
  dev: ["sm", "architect", "dev", "qa", "advisor", "human"], // dev→dev same-sprint (checked below)
  qa: ["sm", "architect", "dev", "verifier", "advisor", "human"],
  verifier: ["sm", "qa", "human"], // one-way reporting
  advisor: ["sm", "architect", "dev", "qa", "verifier", "human"],
  human: ["sm", "architect", "dev", "qa", "verifier", "advisor"], // the SME talks to everyone
};

export const MSG_LIMIT = 20;
export const ARTIFACT_TOKEN_LIMIT = 2_000;

/** The router's view of the a2a_tasks table (implemented by the daemon; keeps a2a store-free). */
export interface TaskThread {
  task_id: string;
  context_id: string;
  messages_json: string;
  artifacts_json: string;
  updated_at: number;
}

export interface RouterDeps {
  roleOf(agentId: string): Role | null;
  /** Same sprint check for dev→dev; default true. */
  sameSprint?(a: string, b: string): boolean;
  thread(taskId: string): TaskThread | undefined;
  createThread(
    taskId: string,
    contextId: string,
    sender: string,
    receiver: string,
    wire: Record<string, unknown>,
  ): void;
  appendMessage(taskId: string, wire: Record<string, unknown>): void;
  addArtifact(taskId: string, artifact: Record<string, unknown>): void;
  isPaused(): boolean;
  deliver(to: string, message: TeamMessage, taskId: string, contextId: string): Promise<boolean>;
  /** Spill a large body into project memory; returns the reference path. */
  writeArtifact(name: string, text: string): string;
  /** Count messages an agent already sent within this thread (defaults to the whole thread). */
  agentMessageCount(thread: TaskThread, agentId: string): number;
  /**
   * Who a broadcast from `from` reaches (§16.3 heads-ups "within the sprint context"): the sender's sprint mates.
   * Without it, broadcasts are recorded only (`queued`).
   */
  broadcastTargets?(from: string, contextId: string): string[];
}

export type RouteResult =
  | {
      ok: true;
      taskId: string;
      recorded: true;
      delivered: boolean;
      artifact?: string;
      queued?: boolean;
      /** Broadcast fan-out: the agents it reached. */
      deliveredTo?: string[];
    }
  | { ok: false; reason: string };

export class A2ARouter {
  constructor(private readonly deps: RouterDeps) {}

  /** Deterministic conversation id: one thread per (contextId, to) pair unless a taskId is given. */
  static threadId(m: TeamMessage, contextId: string): string {
    return `a2a:${contextId}:${m.to === "broadcast" ? "all" : m.to}`;
  }

  mayTalk(from: string, to: string): string | null {
    if (to === "broadcast") return null;
    const fr = this.deps.roleOf(from);
    const tr = this.deps.roleOf(to);
    if (!fr) return `unknown sender ${from}`;
    if (!tr) return `unknown recipient ${to}`;
    if (!MATRIX[fr].includes(tr)) return `${fr} may not message ${tr} (§18.4)`;
    if (fr === "dev" && tr === "dev" && this.deps.sameSprint && !this.deps.sameSprint(from, to))
      return "dev→dev only within the same sprint (§18.4)";
    return null;
  }

  async route(input: unknown, contextId: string): Promise<RouteResult> {
    const parsed = TeamMessageSchema.safeParse(input);
    if (!parsed.success)
      return { ok: false, reason: `not a TeamMessage: ${parsed.error.issues[0]?.message ?? "invalid"}` };
    const m = parsed.data;
    if (this.deps.isPaused()) return { ok: false, reason: "project paused — delivery is held (§18.1)" };
    if (m.to !== "broadcast") {
      const deny = this.mayTalk(m.from, m.to);
      if (deny) return { ok: false, reason: deny };
    }
    const taskId = m.taskId ?? A2ARouter.threadId(m, contextId);

    // >2k tokens → artifact reference (the body is replaced with the pointer + the first line for context).
    let message = m;
    let artifact: string | undefined;
    const approxTokens = Math.ceil(m.body.length / 4);
    if (approxTokens > ARTIFACT_TOKEN_LIMIT) {
      artifact = this.deps.writeArtifact(`msg-${Date.now()}-${m.from.replace(/[^\w-]/g, "")}.md`, m.body);
      message = {
        ...m,
        body: `${m.body.slice(0, 400)}\n… (full message: ${artifact})`,
        data: { ...(m.data ?? {}), artifact },
      };
    }

    const wire = toWireMessage(message, {
      contextId,
      taskId,
      referenceTaskIds: m.taskId && m.taskId !== taskId ? [m.taskId] : [],
    });
    const existing = this.deps.thread(taskId);
    if (!existing) this.deps.createThread(taskId, contextId, m.from, m.to, wire);
    else {
      const n = this.deps.agentMessageCount(existing, m.from);
      if (n >= MSG_LIMIT)
        return {
          ok: false,
          reason: `${m.from} hit the ${MSG_LIMIT}-message limit for ${taskId}; the supervisor flags this pair`,
        };
      this.deps.appendMessage(taskId, wire);
    }
    if (artifact) this.deps.addArtifact(taskId, { name: artifact, parts: [{ kind: "file", ref: artifact }] });

    if (m.to !== "broadcast") {
      const delivered = await this.deps.deliver(m.to, message, taskId, contextId);
      return { ok: true, taskId, recorded: true, delivered, ...(artifact ? { artifact } : {}) };
    }
    if (!this.deps.broadcastTargets)
      return { ok: true, taskId, recorded: true, delivered: false, ...(artifact ? { artifact } : {}), queued: true };
    // Fan-out: each recipient must also pass the who-may-talk matrix (a verifier never reaches devs, etc.).
    const to = [...new Set(this.deps.broadcastTargets(m.from, contextId))].filter(
      (id) => id !== m.from && this.mayTalk(m.from, id) === null,
    );
    const reached: string[] = [];
    for (const id of to) if (await this.deps.deliver(id, { ...message, to: id }, taskId, contextId)) reached.push(id);
    return {
      ok: true,
      taskId,
      recorded: true,
      delivered: reached.length > 0,
      ...(artifact ? { artifact } : {}),
      deliveredTo: reached,
    };
  }
}
