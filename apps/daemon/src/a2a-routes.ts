// A2A relay endpoints (plan P10-08; TA §18.1): the daemon implements the A2ARouter ports against the real
// control store (a2a_tasks threads), the worker supervisor (delivery via steering) and the vault (artifacts).
// Humans post through /projects/:id/messages (public token); agents relay through the worker-token route.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { A2ARouter, type RouterDeps, type TeamMessage } from "@agileforge/a2a";
import { isPaused, type ProjectHub, type ProjectRuntime, vaultDir } from "@agileforge/orchestrator";
import { NotFoundError } from "@agileforge/shared";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

export interface A2aDeps {
  hub: ProjectHub;
  supervisor: { steer: (projectId: string, agentId: string, text: string, followUp: boolean) => Promise<boolean> };
  /** Who sent it (agents arrive with their token identity; the public route is the human). */
  who: (req: Request) => { projectId: string; agentId: string } | undefined;
}

const ROLE_MAP: Record<string, "sm" | "architect" | "dev" | "qa" | "verifier" | "advisor"> = {
  scrum_master: "sm",
  architect: "architect",
  developer: "dev",
  qa: "qa",
  verifier: "verifier",
  advisor: "advisor",
};

/** The sprint an agent is working in: its most recently updated active task's sprint (null = none). */
function activeSprint(rt: ProjectRuntime, agentId: string): string | null {
  const live = rt.repos.tasks
    .where({ project_id: rt.id, assigned_agent_id: agentId })
    .filter((t) => t.sprint_id && t.stage !== "done")
    .sort((x, y) => y.updated_at - x.updated_at);
  return live[0]?.sprint_id ?? null;
}

export function routerFor(rt: ProjectRuntime, deps: A2aDeps): A2ARouter {
  const ports: RouterDeps = {
    // §16.3 heads-ups go to the sender's sprint mates; with no sprint (or from the SME), to every agent.
    broadcastTargets: (from) => {
      const sprint = from === "human" || from === "sme" ? null : activeSprint(rt, from);
      return rt.repos.agents
        .where({ project_id: rt.id })
        .map((a) => a.id)
        .filter((id) => !sprint || activeSprint(rt, id) === sprint);
    },
    roleOf: (id) => {
      if (id === "human" || id === "sme") return "human";
      const a = rt.repos.agents.get(id);
      return a ? (ROLE_MAP[a.role] ?? null) : null;
    },
    sameSprint: (a, b) => {
      const ta = rt.repos.tasks.where({ project_id: rt.id, assigned_agent_id: a })[0];
      const tb = rt.repos.tasks.where({ project_id: rt.id, assigned_agent_id: b })[0];
      if (!ta?.sprint_id || !tb?.sprint_id) return true;
      return ta.sprint_id === tb.sprint_id;
    },
    thread: (taskId) => rt.repos.a2aTasks.get(taskId),
    createThread: (taskId, contextId, sender, receiver, wire) => {
      const now = Date.now();
      rt.repos.a2aTasks.insert({
        task_id: taskId,
        project_id: rt.id,
        context_id: contextId,
        sender,
        receiver,
        state: "working",
        messages_json: JSON.stringify([wire]),
        artifacts_json: "[]",
        reference_task_ids_json: JSON.stringify((wire as { referenceTaskIds?: string[] }).referenceTaskIds ?? []),
        created_at: now,
        updated_at: now,
      });
    },
    appendMessage: (taskId, wire) => {
      const row = rt.repos.a2aTasks.get(taskId);
      if (!row) return;
      rt.repos.a2aTasks.update(taskId, {
        messages_json: JSON.stringify([...JSON.parse(row.messages_json), wire]),
        updated_at: Date.now(),
      });
    },
    addArtifact: (taskId, artifact) => {
      const row = rt.repos.a2aTasks.get(taskId);
      if (!row) return;
      rt.repos.a2aTasks.update(taskId, {
        artifacts_json: JSON.stringify([...JSON.parse(row.artifacts_json), artifact]),
        updated_at: Date.now(),
      });
    },
    isPaused: () => isPaused(rt),
    deliver: async (to, message) => {
      // Heads-ups, questions and answers steer the recipient's live session; other kinds land as status lines.
      const text =
        message.kind === "heads_up" || message.kind === "question" || message.kind === "answer"
          ? `[${message.from}] ${message.body}`
          : `[${message.kind} ${message.from}] ${message.body}`;
      return deps.supervisor.steer(rt.id, to, text, message.kind !== "task_assign");
    },
    writeArtifact: (name, body) => {
      const dir = join(vaultDir(rt), "messages");
      mkdirSync(dir, { recursive: true });
      const to = join(dir, name);
      writeFileSync(to, body, "utf8");
      return `.team-memory/messages/${name}`;
    },
    agentMessageCount: (thread, agentId) =>
      (JSON.parse(thread.messages_json) as { role?: unknown; parts?: { data?: { from?: string } }[] }[]).filter((w) =>
        w.parts?.some((p) => p.data?.from === agentId),
      ).length,
  };
  return new A2ARouter(ports);
}

export function a2aRoutes(r: HttpRouter, deps: A2aDeps): void {
  const send =
    (from: string) =>
    async (req: Request, p: Record<string, string | undefined>): Promise<Response> => {
      const rt = deps.hub.get(p.id!);
      const body = (await req.json().catch(() => ({}))) as { message?: TeamMessage; contextId?: string };
      if (!body.message) throw new NotFoundError("message", "missing body.message");
      const res = await routerFor(rt, deps).route({ ...body.message, from }, body.contextId ?? `sprint-current`);
      return json(res, res.ok ? 200 : 403);
    };

  // SME (human) messages from the Agent detail / Meeting room.
  r.post("/projects/:id/messages", async (req, p) => send("human")(req, { id: p.id }));
  // Agent-to-agent relay (worker token identifies the sender).
  r.post("/internal/projects/:id/messages", async (req, p) => {
    const w = deps.who(req);
    if (!w || w.projectId !== p.id) throw new NotFoundError("worker token", p.id ?? "");
    return send(w.agentId)(req, { id: p.id });
  });
}
