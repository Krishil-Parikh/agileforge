// `none` adapter: runs commands directly on the host. Explicit opt-in, shown in red in the TUI (TA §22.1).
// Still enforces the writable-path policy for fs tools via canWrite(); shell commands are NOT confined.
import { existsSync } from "node:fs";
import type { Sandbox, SandboxPolicy, ShellProcess, ShellResult, ShellRunOptions } from "@agileforge/kernel";
import { isInside } from "./paths.ts";

/** Windows PATH can hold a `bash.exe` that is really a broken WSL launcher; candidates are probed once, then cached. */
const WIN_BASH_FALLBACKS = ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files\\Git\\usr\\bin\\bash.exe"];
let probedBash: string | null | undefined;
export function workingBash(): string | null {
  if (probedBash !== undefined) return probedBash;
  const which = Bun.which("bash");
  const exists = WIN_BASH_FALLBACKS.filter((c) => existsSync(c));
  const candidates = which ? [...exists, which, ...WIN_BASH_FALLBACKS.filter((c) => c !== which)] : exists;
  probedBash = null;
  for (const c of candidates) {
    try {
      const r = Bun.spawnSync([c, "-lc", "exit 0"], {
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
        timeout: 4000,
      });
      if (r.exitCode === 0) {
        probedBash = c;
        break;
      }
    } catch {}
  }
  return probedBash;
}

export function shellArgv(command: string): string[] {
  if (process.platform === "win32") {
    const bash = workingBash();
    return bash ? [bash, "-lc", command] : ["cmd.exe", "/d", "/s", "/c", command];
  }
  return ["/bin/sh", "-c", command];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Kills a process and its children (Windows: taskkill /T; POSIX: process group via negative pid). */
export function killTree(pid: number | undefined, signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): void {
  if (!pid) return;
  try {
    if (process.platform === "win32")
      Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdout: "ignore",
        stderr: "ignore",
      });
    else process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {}
  }
}

export class NoneSandbox implements Sandbox {
  readonly kind = "none" as const;
  readonly warning = "sandbox: none — commands run unconfined on this machine";
  constructor(readonly policy: SandboxPolicy) {}

  canWrite(path: string): boolean {
    return this.policy.writable.some((w) => isInside(w, path));
  }

  spawn(command: string, opts: ShellRunOptions): ShellProcess {
    const started = Date.now();
    const proc = Bun.spawn(shellArgv(command), {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdin: opts.stdin !== undefined ? new TextEncoder().encode(opts.stdin) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      ...(process.platform === "win32" ? {} : { detached: true }),
    });
    let timedOut = false;
    let killed = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killed = true;
          killTree(proc.pid, "SIGKILL");
        }, opts.timeoutMs)
      : undefined;
    const onAbort = () => {
      killed = true;
      killTree(proc.pid, "SIGTERM");
    };
    opts.signal?.addEventListener("abort", onAbort);
    const acc = { stdout: "", stderr: "" };
    const collect = async (s: ReadableStream<Uint8Array>, key: "stdout" | "stderr") => {
      const dec = new TextDecoder();
      for await (const chunk of s) {
        const t = dec.decode(chunk, { stream: true });
        acc[key] += t;
        opts.onOutput?.(t, key);
      }
    };
    const drains = [collect(proc.stdout, "stdout"), collect(proc.stderr, "stderr")];
    const exited = (async (): Promise<ShellResult> => {
      const exitCode = await proc.exited;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      // After a kill an orphaned grandchild (MSYS sleep.exe) can keep the pipes open — bounded drain.
      if (killed) await Promise.race([Promise.allSettled(drains), sleep(300)]);
      else await Promise.allSettled(drains);
      return { exitCode, stdout: acc.stdout, stderr: acc.stderr, timedOut, durationMs: Date.now() - started };
    })();
    return {
      pid: proc.pid,
      exited,
      kill: (sig = "SIGTERM") => {
        killed = true;
        killTree(proc.pid, sig);
      },
    };
  }

  run(command: string, opts: ShellRunOptions): Promise<ShellResult> {
    return this.spawn(command, opts).exited;
  }
}
