#!/usr/bin/env bun
// apps/worker — one OS process per agent (TA §5): hosts an A2A server, runs the harness, talks to models only
// through the daemon's LLM proxy (it never holds API keys, TA §22.3).
import { join } from "node:path";
import { serveAgent } from "@agileforge/a2a";
import { loadProfile, PROFILES_DIR } from "@agileforge/agents";
import { userText } from "@agileforge/harness";
import { createLLM } from "@agileforge/llm";
import { chooseSandbox, type SandboxKind } from "@agileforge/sandbox";
import { AgentRuntime, type TaskAssignment } from "./agent.ts";
import { DaemonLink } from "./daemon-link.ts";

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`missing ${name}`);
  return v;
}

export async function startWorker() {
  const cfg = {
    daemonUrl: env("AF_DAEMON_URL"),
    token: env("AF_WORKER_TOKEN"),
    projectId: env("AF_PROJECT_ID"),
    projectName: env("AF_PROJECT_NAME", "project"),
    agentId: env("AF_AGENT_ID"),
    displayName: env("AF_DISPLAY_NAME", env("AF_AGENT_ID")),
    profilePath: env("AF_PROFILE", join(PROFILES_DIR, "developer.md")),
    agentDir: env("AF_AGENT_DIR"),
    repo: env("AF_REPO"),
    autoApprove: process.env.AF_AUTO_APPROVE === "1",
    skills: (process.env.AF_SKILLS ?? "").split(",").filter(Boolean),
  };
  const link = new DaemonLink(cfg);
  const llm = createLLM({ mode: "proxy", endpoint: cfg.daemonUrl, token: cfg.token });
  const profile = loadProfile(cfg.profilePath);
  // srt → docker → none (explicit). AF_SANDBOX overrides the profile (tests, or a user who opted into `none`).
  const sandbox = await chooseSandbox((process.env.AF_SANDBOX as SandboxKind | undefined) ?? profile.sandbox);
  const runtime = new AgentRuntime({
    projectId: cfg.projectId,
    projectName: cfg.projectName,
    agentId: cfg.agentId,
    displayName: cfg.displayName,
    profile,
    agentDir: cfg.agentDir,
    repo: cfg.repo,
    skills: cfg.skills,
    llm,
    link,
    autoApprove: cfg.autoApprove,
    sandboxKind: sandbox.kind,
  });
  const unknown = runtime.reconcile();
  const server = serveAgent({
    agentId: cfg.agentId,
    // The profile's role (qa, verifier, …), not a hard-coded "developer" (every agent card used to say developer).
    role: profile.role,
    description: `${cfg.displayName} (${profile.role}) on ${cfg.projectName}`,
    token: cfg.token,
    handle: async ({ message, text, signal, progress }) => {
      if (message?.kind === "task_assign" && message.data) {
        const t = message.data as unknown as TaskAssignment;
        const r = await runtime.runTask(t, progress, signal);
        const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { windowsHide: true, cwd: t.worktree })
          .stdout.toString()
          .trim();
        // §18.2: running out of turns or budget is not a failure the agent can fix alone — it needs a human
        // decision (more budget / guidance), so it ends the A2A task as INPUT_REQUIRED and becomes an approval.
        const needsHuman = r.stopReason === "max_turns" || r.stopReason === "budget";
        return {
          state: r.stopReason === "done" ? "completed" : needsHuman ? "input_required" : "failed",
          text: r.finalText || r.error || r.stopReason,
          data: { stopReason: r.stopReason, turns: r.turns, headSha: head, ...(r.error ? { error: r.error } : {}) },
        };
      }
      // Anything else (questions, heads-ups) is delivered as steering or follow-up text.
      if (message?.kind === "heads_up" || message?.kind === "question") runtime.queue.steer(userText(text));
      else runtime.queue.followUp(userText(text));
      return { state: "completed", text: "queued" };
    },
  });
  // Steering endpoint for `:agent message` (design §7.3).
  const control = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.headers.get("authorization") !== `Bearer ${cfg.token}`)
        return new Response("unauthorized", { status: 401 });
      const u = new URL(req.url);
      if (u.pathname === "/steer" && req.method === "POST") {
        const { text, followUp } = (await req.json()) as { text: string; followUp?: boolean };
        if (followUp) runtime.queue.followUp(userText(`[from SME] ${text}`));
        else runtime.queue.steer(userText(`[from SME] ${text}`));
        return Response.json({ ok: true });
      }
      if (u.pathname === "/abort" && req.method === "POST") {
        runtime.abort();
        return Response.json({ ok: true });
      }
      if (u.pathname === "/pause" && req.method === "POST") {
        runtime.pause.pause();
        link.event({ type: "agent.status_changed", payload: { from: "working", to: "paused" } });
        return Response.json({ ok: true });
      }
      if (u.pathname === "/resume" && req.method === "POST") {
        runtime.pause.resume();
        link.event({ type: "agent.status_changed", payload: { from: "paused", to: "working" } });
        return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    },
  });
  await link.register(server.url, process.pid, {
    kind: sandbox.kind,
    degraded: sandbox.degraded,
    skipped: sandbox.skipped,
  });
  await fetch(`${cfg.daemonUrl}/internal/workers/control`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    body: JSON.stringify({ projectId: cfg.projectId, agentId: cfg.agentId, url: `http://127.0.0.1:${control.port}` }),
  }).catch(() => {});
  if (unknown) link.event({ type: "agent.restarted", payload: { fromLeafId: runtime.session.leaf } });
  const shutdown = async () => {
    runtime.abort();
    await link.flush();
    server.stop();
    control.stop(true);
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  // Orphan guard: if the daemon dies (kill -9), workers must not keep editing files nobody supervises.
  let misses = 0;
  const heartbeat = setInterval(async () => {
    const ok = await fetch(`${cfg.daemonUrl}/health`, { signal: AbortSignal.timeout(3000) })
      .then((r) => r.status !== 0)
      .catch(() => false);
    misses = ok ? 0 : misses + 1;
    if (misses >= 3) {
      clearInterval(heartbeat);
      await shutdown();
    }
  }, 5000);
  return { server, control, runtime };
}

if (import.meta.main) {
  startWorker().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
