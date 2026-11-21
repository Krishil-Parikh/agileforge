// Daemon discovery (TA §5): the daemon writes ~/.agileforge/service.json (0600) with its URL and a bearer token;
// clients (TUI, CLI, workers) find it there.
// Adapted from anomalyco/opencode@7f513b15b7:packages/client/src/promise/service.ts + service-probe.ts —
// basic auth → bearer token, XDG path → ~/.agileforge, version gate kept, PTY handoff and contender pool removed
// (one daemon spawn attempt with polling is enough for a single-user local tool).
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface ServiceInfo {
  id: string;
  version: string;
  url: string;
  pid: number;
  token: string;
  startedAt: number;
}

export interface Endpoint {
  url: string;
  token: string;
}

export const PROTOCOL_VERSION = "1";

export function agileforgeHomeDir(): string {
  return process.env.AGILEFORGE_HOME ?? join(homedir(), ".agileforge");
}

export function serviceFile(home = agileforgeHomeDir()): string {
  return join(home, "service.json");
}

export function readService(file = serviceFile()): ServiceInfo | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as ServiceInfo;
  } catch {
    return undefined;
  }
}

export function writeService(info: ServiceInfo, file = serviceFile()): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(info, null, 2), { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

export function removeService(info: ServiceInfo, file = serviceFile()): void {
  const cur = readService(file);
  if (cur && cur.id === info.id) rmSync(file, { force: true });
}

export function authHeaders(ep: Endpoint): Record<string, string> {
  return { authorization: `Bearer ${ep.token}` };
}

export type ProbeState = "ready" | "unreachable" | "incompatible";

/** Asks a registered daemon for /health and checks it is the same process. */
export async function probe(info: ServiceInfo, timeoutMs = 1500): Promise<ProbeState> {
  try {
    const r = await fetch(new URL("/health", info.url), {
      headers: authHeaders(info),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.status === 404) return "incompatible";
    if (!r.ok) return "unreachable";
    const body = (await r.json()) as { pid?: number; protocol?: string };
    if (body.pid !== info.pid) return "unreachable";
    return body.protocol === PROTOCOL_VERSION ? "ready" : "incompatible";
  } catch {
    return "unreachable";
  }
}

/** A healthy daemon's endpoint, or undefined. Never starts one. */
export async function discover(file = serviceFile()): Promise<Endpoint | undefined> {
  const info = readService(file);
  if (!info) return undefined;
  return (await probe(info)) === "ready" ? { url: info.url, token: info.token } : undefined;
}

export interface EnsureOptions {
  file?: string;
  /** Command that starts the daemon in the background. */
  command: string[];
  timeoutMs?: number;
  env?: Record<string, string>;
  onStart?: () => void;
}

/** Discover, or spawn the daemon detached and wait until it answers. */
export async function ensure(opts: EnsureOptions): Promise<Endpoint> {
  const file = opts.file ?? serviceFile();
  const found = await discover(file);
  if (found) return found;
  opts.onStart?.();
  const [cmd, ...args] = opts.command;
  if (!cmd) throw new Error("missing daemon command");
  const child = spawn(cmd, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, ...opts.env },
  });
  child.unref();
  const deadline = Date.now() + (opts.timeoutMs ?? 15_000);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const ep = await discover(file);
    if (ep) return ep;
  }
  throw new Error(`daemon did not start within ${opts.timeoutMs ?? 15_000}ms (see ~/.agileforge/logs/daemon.log)`);
}

/** SIGTERM, then SIGKILL after a grace period; removes the registration. */
export async function stop(file = serviceFile(), graceMs = 5000): Promise<boolean> {
  const info = readService(file);
  if (!info) return false;
  const alive = () => {
    try {
      process.kill(info.pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    await fetch(new URL("/shutdown", info.url), {
      method: "POST",
      headers: authHeaders(info),
      signal: AbortSignal.timeout(1000),
    });
  } catch {
    try {
      process.kill(info.pid, "SIGTERM");
    } catch {}
  }
  const deadline = Date.now() + graceMs;
  while (alive() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  if (alive()) {
    try {
      process.kill(info.pid, "SIGKILL");
    } catch {}
  }
  removeService(info, file);
  return true;
}
