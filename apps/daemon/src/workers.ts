// Worker supervisor (TA §5): one OS process per agent; restart on crash and replay from the last durable cursor
// (the worker reconciles its own ledger on start); stop with SIGTERM then SIGKILL.
import { join } from "node:path";
import { NO_KEYS_ENV } from "@agileforge/llm";
import { type AgentHost, agentPaths, type ProjectRuntime } from "@agileforge/orchestrator";
import { killTree, randomToken } from "@agileforge/shared";
import { parseJson } from "@agileforge/store";

/** Skills mounted for an agent (roster, TA §14.3); the worker loads only these. */
const skillsOf = (rt: ProjectRuntime, agentId: string): string[] =>
  parseJson<string[]>(rt.repos.agents.get(agentId)?.skills_json, []);

export const WORKER_ENTRY = join(import.meta.dir, "..", "..", "worker", "src", "main.ts");

interface WorkerProc {
  rt: ProjectRuntime;
  projectId: string;
  agentId: string;
  token: string;
  proc: ReturnType<typeof Bun.spawn>;
  url: string | null;
  controlUrl: string | null;
  ready: Promise<string>;
  resolveReady: (url: string) => void;
  restarts: number;
  stopping: boolean;
}

export interface SupervisorDeps {
  daemonUrl: () => string;
  registerToken: (token: string, who: { projectId: string; agentId: string }) => void;
  revokeToken: (token: string) => void;
  autoApprove?: boolean;
  /** Force a sandbox kind for every worker (tests use "none"). */
  sandbox?: "srt" | "docker" | "none";
  maxRestarts?: number;
}

export class WorkerSupervisor implements AgentHost {
  private workers = new Map<string, WorkerProc>();
  constructor(private readonly d: SupervisorDeps) {}

  private key(projectId: string, agentId: string) {
    return `${projectId}/${agentId}`;
  }

  async ensureWorker(rt: ProjectRuntime, agentId: string, opts: { profile: string; displayName: string }) {
    const k = this.key(rt.id, agentId);
    let w = this.workers.get(k);
    if (!w || w.proc.exitCode !== null) w = this.spawn(rt, agentId, opts, w?.restarts ?? 0);
    const url = await Promise.race([
      w.ready,
      new Promise<string>((_, rej) =>
        setTimeout(() => rej(new Error(`worker ${agentId} did not register within 30s`)), 30_000),
      ),
    ]);
    return { url, token: w.token };
  }

  private spawn(
    rt: ProjectRuntime,
    agentId: string,
    opts: { profile: string; displayName: string },
    restarts: number,
  ): WorkerProc {
    const token = randomToken();
    this.d.registerToken(token, { projectId: rt.id, agentId });
    const paths = agentPaths(rt.id, agentId);
    let resolveReady!: (u: string) => void;
    const ready = new Promise<string>((r) => {
      resolveReady = r;
    });
    const profilePath = join(import.meta.dir, "..", "..", "..", "profiles", `${opts.profile}.md`);
    const proc = Bun.spawn([process.execPath, "--no-env-file", WORKER_ENTRY], {
      env: {
        ...process.env,
        AF_DAEMON_URL: this.d.daemonUrl(),
        AF_WORKER_TOKEN: token,
        AF_PROJECT_ID: rt.id,
        AF_PROJECT_NAME: rt.project.name,
        AF_AGENT_ID: agentId,
        AF_DISPLAY_NAME: opts.displayName,
        AF_PROFILE: profilePath,
        AF_AGENT_DIR: paths.root,
        AF_TRACE_DIR: join(rt.paths.logs, "trace"),
        AF_REPO: rt.project.repo_path,
        AF_SKILLS: skillsOf(rt, agentId).join(","),
        ...(this.d.autoApprove ? { AF_AUTO_APPROVE: "1" } : {}),
        ...(this.d.sandbox ? { AF_SANDBOX: this.d.sandbox } : {}),
        // Keys never reach workers (TA §22.3).
        ...NO_KEYS_ENV,
      },
      stdout: "ignore",
      stderr: "pipe",
      windowsHide: true,
    });
    const w: WorkerProc = {
      rt,
      projectId: rt.id,
      agentId,
      token,
      proc,
      url: null,
      controlUrl: null,
      ready,
      resolveReady,
      restarts,
      stopping: false,
    };
    this.workers.set(this.key(rt.id, agentId), w);
    rt.tx(() => {
      // A pause belongs to the process it was asked of; a new one starts awake.
      if (rt.repos.agents.get(agentId)?.status === "paused") rt.repos.agents.update(agentId, { status: "idle" });
      rt.emit({ type: "agent.status_changed", agentId, payload: { from: "stopped", to: "idle" } });
    });
    void (async () => {
      const errText = proc.stderr ? await new Response(proc.stderr as ReadableStream).text().catch(() => "") : "";
      const code = await proc.exited;
      this.d.revokeToken(token);
      if (w.stopping) return;
      rt.tx(() => {
        rt.emit({ type: "agent.crashed", agentId, payload: { exitCode: code, error: errText.slice(-2000) } });
        if (rt.repos.agents.get(agentId)) rt.repos.agents.update(agentId, { status: "error" });
      });
      if (restarts < (this.d.maxRestarts ?? 3)) {
        const again = this.spawn(rt, agentId, opts, restarts + 1);
        rt.tx(() => rt.emit({ type: "agent.restarted", agentId, payload: {} }));
        void again.ready.then(() =>
          rt.tx(() => rt.repos.agents.get(agentId) && rt.repos.agents.update(agentId, { status: "idle" })),
        );
      }
    })();
    return w;
  }

  /** Called from /internal/workers/register. */
  registered(projectId: string, agentId: string, url: string): void {
    const w = this.workers.get(this.key(projectId, agentId));
    if (!w) return;
    w.url = url;
    w.resolveReady(url);
  }

  controlRegistered(projectId: string, agentId: string, url: string): void {
    const w = this.workers.get(this.key(projectId, agentId));
    if (w) w.controlUrl = url;
  }

  async steer(projectId: string, agentId: string, text: string, followUp: boolean): Promise<boolean> {
    const w = this.workers.get(this.key(projectId, agentId));
    if (!w?.controlUrl) return false;
    const r = await fetch(`${w.controlUrl}/steer`, {
      method: "POST",
      headers: { authorization: `Bearer ${w.token}`, "content-type": "application/json" },
      body: JSON.stringify({ text, followUp }),
    }).catch(() => null);
    return !!r?.ok;
  }

  async stop(projectId: string, agentId: string, graceMs = 5000): Promise<void> {
    const w = this.workers.get(this.key(projectId, agentId));
    if (!w) return;
    w.stopping = true;
    // Windows ends a process at once, so the worker cannot stop the commands it was running: end them with it.
    if (process.platform === "win32") killTree(w.proc.pid);
    else w.proc.kill("SIGTERM");
    const t = setTimeout(() => w.proc.kill("SIGKILL"), graceMs);
    await w.proc.exited;
    clearTimeout(t);
    this.workers.delete(this.key(projectId, agentId));
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.workers.values()].map((w) => this.stop(w.projectId, w.agentId)));
  }

  private async control(w: WorkerProc, path: "/pause" | "/resume" | "/abort"): Promise<boolean> {
    if (!w.controlUrl) return false;
    const r = await fetch(`${w.controlUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${w.token}` },
    }).catch(() => null);
    return !!r?.ok;
  }

  private of(projectId: string): WorkerProc[] {
    return [...this.workers.values()].filter((w) => w.projectId === projectId);
  }

  // ---- WorkerControl (orchestrator pause/resume/fork) ----
  async pauseAgents(projectId: string): Promise<void> {
    await Promise.all(this.of(projectId).map((w) => this.control(w, "/pause")));
  }
  async resumeAgents(projectId: string): Promise<void> {
    await Promise.all(this.of(projectId).map((w) => this.resumeAgent(projectId, w.agentId)));
  }
  async stopAgents(projectId: string): Promise<void> {
    await Promise.all(this.of(projectId).map((w) => this.stop(w.projectId, w.agentId)));
  }

  // ---- per-agent control (design §6.9: p pause, k kill and restart from the last cursor) ----
  async pauseAgent(projectId: string, agentId: string): Promise<boolean> {
    const w = this.workers.get(this.key(projectId, agentId));
    if (!w || !(await this.control(w, "/pause"))) return false;
    w.rt.tx(() => w.rt.repos.agents.update(agentId, { status: "paused" }));
    return true;
  }
  async resumeAgent(projectId: string, agentId: string): Promise<boolean> {
    const w = this.workers.get(this.key(projectId, agentId));
    if (!w || !(await this.control(w, "/resume"))) return false;
    const { agents, tasks } = w.rt.repos;
    if (agents.get(agentId)?.status === "paused") {
      const busy = tasks.where({ project_id: projectId, assigned_agent_id: agentId, stage: "working" }).length > 0;
      w.rt.tx(() => agents.update(agentId, { status: busy ? "working" : "idle" }));
    }
    return true;
  }
  /** Kill and let the next dispatch respawn it; the new process reconciles its ledger from the durable cursor. */
  async restartAgent(projectId: string, agentId: string): Promise<void> {
    await this.stop(projectId, agentId);
  }

  list(): Array<{ projectId: string; agentId: string; pid: number | undefined; url: string | null }> {
    return [...this.workers.values()].map((w) => ({
      projectId: w.projectId,
      agentId: w.agentId,
      pid: w.proc.pid,
      url: w.url,
    }));
  }
}
