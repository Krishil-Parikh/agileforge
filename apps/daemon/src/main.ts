#!/usr/bin/env bun
// agileforged — the long-running daemon (TA §5). Single instance per machine; clients find it via service.json.
// Adapted lifecycle from OpenCode's background service (vendor/opencode/packages/client/src/promise/service.ts):
// write registration after the server listens, remove it on shutdown only if it is still ours.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  codeStamp,
  liveness,
  readService,
  removeService,
  type ServiceInfo,
  serviceFile,
  writeService,
} from "@agileforge/events";
import type { DirectLLM } from "@agileforge/llm";
import {
  docsDraftRunner,
  homeDir,
  ingestingRunner,
  initializingRunner,
  kickoffRunner,
  LifecycleDriver,
  ProjectHub,
  preflightRunner,
  recover,
  recoveryInfo,
  registerMergeEffects,
  retroRunner,
  smeReviewRunner,
  sprintActiveRunner,
  sprintPlanningRunner,
  sprintReviewRunner,
  superviseTick,
  teamFormingRunner,
  verifyingRunner,
} from "@agileforge/orchestrator";
import { newId, randomToken, redact } from "@agileforge/shared";
import { createDaemonLLM } from "./llm.ts";
import { deliverNotices } from "./notices.ts";
import { type DaemonContext, serve } from "./server.ts";
import { WorkerSupervisor } from "./workers.ts";

export const VERSION = "0.1.0";

export interface StartOptions {
  home?: string;
  port?: number;
  /** Sprint timebox in days (TA §16.7 review trigger); default 3. */
  sprintDays?: number;
  /** Register in service.json (false for in-process tests). */
  register?: boolean;
  extend?: DaemonContext["extend"];
  onProjectCreated?: DaemonContext["onProjectCreated"];
  /** Inject an LLM client (tests use the fake provider). */
  llm?: (hub: ProjectHub) => DirectLLM;
  /** Auto-approve `ask` permissions in workers (tests / unattended evals). */
  autoApprove?: boolean;
  /** Supervisor tick interval (default 30 s). */
  superviseEveryMs?: number;
  /** Force a sandbox kind for all workers. */
  sandbox?: "srt" | "docker" | "none";
  /** Resolve preflight install prompts without a human (tests/evals). */
  preflightAuto?: "skip" | "install";
  /** Skip Graphify's LLM semantic pass over documents (tests / offline runs). */
  codeOnlyGraph?: boolean;
}

export interface RunningDaemon {
  ctx: DaemonContext;
  info: ServiceInfo;
  stop(): Promise<void>;
}

export async function startDaemon(opts: StartOptions = {}): Promise<RunningDaemon> {
  const home = opts.home ?? homeDir();
  if (opts.home) process.env.AGILEFORGE_HOME = opts.home;
  const file = serviceFile(home);
  if (opts.register !== false) {
    const existing = readService(file);
    // "busy" counts as running: a daemon blocked on a slow synchronous step is still the one instance.
    const state = existing && existing.pid !== process.pid ? await liveness(existing, 5000) : "dead";
    if (existing && (state === "ready" || state === "busy")) {
      throw new Error(`agileforged is already running (pid ${existing.pid}, ${existing.url})`);
    }
  }
  const logDir = join(home, "logs");
  mkdirSync(logDir, { recursive: true });
  const logFile = join(logDir, "daemon.log");
  const llmRef: { secrets: () => string[] } = { secrets: () => [] };
  const hub = new ProjectHub(home, () => llmRef.secrets());
  const llm = opts.llm ? opts.llm(hub) : createDaemonLLM(hub);
  llmRef.secrets = () => llm.secrets();
  const log = (msg: string) => appendFileSync(logFile, `${new Date().toISOString()} ${redact(msg, llm.secrets())}\n`);

  let stopping: Promise<void> | null = null;
  const urlRef = { url: "" };
  const workerTokens = new Map<string, { projectId: string; agentId: string }>();
  const supervisor = new WorkerSupervisor({
    daemonUrl: () => urlRef.url,
    registerToken: (t, who) => workerTokens.set(t, who),
    revokeToken: (t) => workerTokens.delete(t),
    ...(opts.autoApprove ? { autoApprove: true } : {}),
    ...(opts.sandbox ? { sandbox: opts.sandbox } : {}),
  });
  // Embeddings through the daemon's LLM client; vectors are null when no embedder exists (no_embeddings).
  const embedder = {
    async embed(texts: string[]) {
      const r = await llm.embed(texts);
      return { vectors: r.vectors, model: r.model };
    },
  };
  // Graphify's semantic pass (docs → concepts/WHY) on the `cheap` profile, attributed to the project being ingested (costs and budgets).
  const graphLLM = (projectId: string) => async (prompt: string) => {
    const r = await llm.complete({
      profile: "cheap",
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
      maxOutputTokens: 2000,
      temperature: 0,
      attribution: { projectId, agentId: "graphify", purpose: "graphify_semantic" },
    });
    return r.message.content.map((p) => (p.type === "text" ? p.text : "")).join("");
  };
  const nudge = (rt: Parameters<LifecycleDriver["advance"]>[0]) =>
    void queueMicrotask(() =>
      driver
        .advance(rt)
        .catch((e) => log(`lifecycle nudge ${rt.id}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)),
    );
  const driver = new LifecycleDriver({ log }).register(
    initializingRunner,
    preflightRunner(opts.preflightAuto ? { auto: opts.preflightAuto } : {}),
    ingestingRunner({ embedder, ...(opts.codeOnlyGraph ? {} : { graphLLM }) }),
    teamFormingRunner({ llm, ...(opts.autoApprove ? { autoApprove: true } : {}) }),
    kickoffRunner({ llm }),
    docsDraftRunner({ llm }),
    smeReviewRunner(),
    sprintPlanningRunner({ llm, host: supervisor, onSettled: nudge }),
    sprintActiveRunner({
      llm,
      host: supervisor,
      ...(opts.sprintDays ? { sprintDays: opts.sprintDays } : {}),
      onSettled: nudge,
    }),
    sprintReviewRunner({ llm, host: supervisor, onSettled: nudge }),
    retroRunner({ llm, host: supervisor, onSettled: nudge }),
    verifyingRunner({ llm }),
  );
  // Post-merge effects run through the outbox (P9-06): git_merge / graph_refresh / notify handlers registered
  // per project before the outbox starts; the listener hook stays for tests and extra subscribers.
  const attachEffects = (rt: Parameters<typeof registerMergeEffects>[0]) => {
    try {
      registerMergeEffects(rt, { embedder });
    } catch {
      /* already registered (resume of an attached project) */
    }
  };
  for (const rt of hub.all()) attachEffects(rt);
  const prevCreated = opts.onProjectCreated;
  const onProjectCreated = (id: string) => {
    attachEffects(hub.get(id));
    prevCreated?.(id);
  };
  // graph_refresh + notify now run through the outbox (registerMergeEffects); mergeListeners stay available
  // for extra subscribers but the daemon no longer double-refreshes here.
  // "integrated moved" / lease-request notices reach the addressed agent's live session (P10-10).
  deliverNotices((fn) => hub.onEvent(fn), supervisor);
  // Supervisor (TA §20.2, P11-09): rule-based detectors every 30 s over each open project.
  let supervising = false;
  const superviseTimer = setInterval(() => {
    if (supervising) return;
    supervising = true;
    void (async () => {
      for (const rt of hub.all())
        await superviseTick(rt, {
          steer: (agentId, text) => supervisor.steer(rt.id, agentId, text, false),
          restart: (agentId) => supervisor.restartAgent(rt.id, agentId),
          pause: (agentId) => supervisor.pauseAgent(rt.id, agentId),
        }).catch((e) => log(`supervisor ${rt.id}: ${e instanceof Error ? e.message : String(e)}`));
    })().finally(() => {
      supervising = false;
    });
  }, opts.superviseEveryMs ?? 30_000);
  const ctx: DaemonContext = {
    supervisor,
    driver,
    embedder,
    hub,
    llm,
    token: randomToken(),
    workerTokens,
    version: VERSION,
    startedAt: Date.now(),
    shutdown: () => void stopAll(),
    ...(opts.extend ? { extend: opts.extend } : {}),
    onProjectCreated,
  };
  const server = serve(ctx, opts.port ?? 0);
  const info: ServiceInfo = {
    id: newId("svc"),
    version: VERSION,
    url: `http://127.0.0.1:${server.port}`,
    pid: process.pid,
    token: ctx.token,
    startedAt: ctx.startedAt,
    codeStamp: codeStamp(),
  };
  urlRef.url = info.url;
  // Crash recovery (TA §24.4) before anything resumes.
  for (const rt of hub.all()) {
    const r = recover(rt);
    if (r) log(`recovery required for ${rt.id}: ${r.summary}`);
    rt.outbox.start();
  }
  // Resume lifecycles of started projects that are neither paused nor waiting for recovery (runners are idempotent).
  for (const rt of hub.all()) {
    const started = rt.store.get<{ v: string }>("SELECT value_json AS v FROM project_inputs WHERE key='started'");
    if (started && !rt.project.paused && !recoveryInfo(rt).needed)
      void driver.advance(rt).catch((e) => log(`lifecycle ${rt.id}: ${e}`));
  }
  if (opts.register !== false) writeService(info, file);
  log(`started pid=${process.pid} url=${info.url}`);

  async function stopAll(): Promise<void> {
    if (stopping) return stopping;
    stopping = (async () => {
      log("stopping");
      clearInterval(superviseTimer);
      for (const rt of hub.all()) rt.shuttingDown = true; // interrupted tasks requeue instead of blocking
      await supervisor.stopAll();
      for (const rt of hub.all()) await rt.outbox.drain();
      server.stop(true);
      hub.closeAll();
      if (opts.register !== false) removeService(info, file);
      log("stopped");
    })();
    return stopping;
  }
  return { ctx, info, stop: stopAll };
}

if (import.meta.main) {
  try {
    const d = await startDaemon({ port: Number(process.env.AGILEFORGE_PORT ?? 0) });
    console.log(`agileforged ${VERSION} listening on ${d.info.url} (pid ${process.pid})`);
    const exit = async () => {
      await d.stop();
      process.exit(0);
    };
    process.on("SIGINT", exit);
    process.on("SIGTERM", exit);
    d.ctx.shutdown = () => void exit();
  } catch (e) {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(1);
  }
}
