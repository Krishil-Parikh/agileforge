// M3 exit criterion (TA §28): kill the daemon mid-task, restart, resume correctly.
// A real daemon subprocess (scripted fake model) is SIGKILLed while a worker's shell tool call is IN_FLIGHT.
// The restarted daemon must mark the call OUTCOME_UNKNOWN, block the interrupted task with a reason, and flag the
// project "Recovery required" until the human resumes. CHAOS_ITER=20 repeats it (plan P6-14); CI runs it once.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient, discover, type ProjectState, type ProjectSummary } from "@agileforge/events";
import { fake } from "@agileforge/llm";
import { startDaemon } from "../src/index.ts";

const DAEMON = join(import.meta.dir, "..", "src", "main.ts");
const iterations = Number(process.env.CHAOS_ITER ?? 1);

async function until<T>(fn: () => Promise<T | undefined>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => undefined);
    if (v !== undefined) return v;
    await Bun.sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`);
}

for (let i = 0; i < iterations; i++) {
  test(`chaos #${i + 1}: SIGKILL the daemon during an in-flight tool call, then recover`, async () => {
    const home = mkdtempSync(join(tmpdir(), "af-chaos-"));
    const script = join(home, "script.jsonl");
    writeFileSync(
      script,
      `${JSON.stringify({ request: {}, events: fake.toolCall("shell", { command: "sleep 4", timeoutSec: 60 }, "c-sleep") })}\n`,
    );
    const env = { ...process.env, AGILEFORGE_HOME: home, AGILEFORGE_FAKE_SCRIPT: script, AF_SANDBOX: "none" };
    const proc = Bun.spawn([process.execPath, DAEMON], { env, stdout: "ignore", stderr: "ignore" });
    const ep = await until(() => discover(join(home, "service.json")), 20_000, "daemon start");
    const api = new DaemonClient(ep);
    const p = await api.post<ProjectSummary>("/projects", {
      name: "chaos",
      problemStatement: "x",
      source: { type: "greenfield" },
    });
    await api.post(`/projects/${p.id}/tasks/run`, {
      card: { id: "T-001", title: "Sleep then crash", allowed_paths: ["**"] },
    });
    // `sleep` matches the developer profile's `"*": ask` shell rule, so the human approves it first.
    const ap = await until(
      async () =>
        (await api.get<Array<{ id: string; status: string }>>(`/projects/${p.id}/approvals?status=pending`))[0],
      30_000,
      "privileged_shell approval",
    );
    await api.post(`/projects/${p.id}/approvals/${ap.id}`, { decision: "approved" });
    await until(
      async () => ((await api.events(p.id, 0)).some((e) => e.type === "tool.started") ? true : undefined),
      30_000,
      "tool.started",
    );
    await Bun.sleep(500); // the ledger mirror (IN_FLIGHT) lands before tool.started is batched; give it a beat
    proc.kill("SIGKILL");
    await proc.exited;

    const d = await startDaemon({ home, register: false, sandbox: "none" });
    try {
      const api2 = new DaemonClient({ url: d.info.url, token: d.info.token });
      const st = await api2.get<ProjectState>(`/projects/${p.id}/state`);
      expect(st.project.needsRecovery).toBe(true);
      expect(st.project.badge).toBe("RECOVERY");
      expect(st.project.recoverySummary).toContain("interrupted (T-001)");
      expect(st.tasks.find((t) => t.id === "T-001")?.stage).toBe("blocked");
      const rt = d.ctx.hub.get(p.id);
      const exec = rt.repos.toolExecutions.get("c-sleep");
      if (exec) expect(exec.state).toBe("OUTCOME_UNKNOWN");
      expect(rt.store.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_executions WHERE state='IN_FLIGHT'")!.n).toBe(
        0,
      );
      // Resume clears the recovery flag.
      await api2.post(`/projects/${p.id}/resume`, {});
      const after = await api2.get<ProjectState>(`/projects/${p.id}/state`);
      expect(after.project.needsRecovery).toBe(false);
    } finally {
      await d.stop();
    }
  }, 120_000);
}
