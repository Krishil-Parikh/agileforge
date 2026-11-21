// `none` adapter: runs commands directly on the host. Explicit opt-in, shown in red in the TUI (TA §22.1).
// Still enforces the writable-path policy for fs tools via canWrite(); shell commands are NOT confined.
import type { Sandbox, SandboxPolicy, ShellProcess, ShellResult, ShellRunOptions } from "@agileforge/kernel";
import { isInside } from "./paths.ts";

export function shellArgv(command: string): string[] {
  if (process.platform === "win32") {
    const bash = Bun.which("bash");
    return bash ? [bash, "-lc", command] : ["cmd.exe", "/d", "/s", "/c", command];
  }
  return ["/bin/sh", "-c", command];
}

/** Kills a process and its children (Windows: taskkill /T; POSIX: process group via negative pid). */
export function killTree(pid: number | undefined, signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): void {
  if (!pid) return;
  try {
    if (process.platform === "win32")
      Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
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
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(proc.pid, "SIGKILL");
        }, opts.timeoutMs)
      : undefined;
    const onAbort = () => killTree(proc.pid, "SIGTERM");
    opts.signal?.addEventListener("abort", onAbort);
    const collect = async (s: ReadableStream<Uint8Array>, name: "stdout" | "stderr") => {
      const dec = new TextDecoder();
      let out = "";
      for await (const chunk of s) {
        const t = dec.decode(chunk, { stream: true });
        out += t;
        opts.onOutput?.(t, name);
      }
      return out;
    };
    const exited = (async (): Promise<ShellResult> => {
      const [stdout, stderr] = await Promise.all([collect(proc.stdout, "stdout"), collect(proc.stderr, "stderr")]);
      const exitCode = await proc.exited;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      return { exitCode, stdout, stderr, timedOut, durationMs: Date.now() - started };
    })();
    return { pid: proc.pid, exited, kill: (sig = "SIGTERM") => killTree(proc.pid, sig) };
  }

  run(command: string, opts: ShellRunOptions): Promise<ShellResult> {
    return this.spawn(command, opts).exited;
  }
}
