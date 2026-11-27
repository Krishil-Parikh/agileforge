// `docker` adapter (TA §22.1: stronger isolation). Each command runs in a fresh container that mounts only the
// policy's writable paths (read-write) — nothing else of the host is visible, so denyRead is structural.
import { basename } from "node:path";
import type { Sandbox, SandboxPolicy, ShellProcess, ShellResult, ShellRunOptions } from "@agileforge/kernel";
import { killTree } from "./none.ts";
import { isInside } from "./paths.ts";

export const DEFAULT_IMAGE = process.env.AGILEFORGE_SANDBOX_IMAGE ?? "oven/bun:1-debian";

export function dockerAvailable(): { available: boolean; reason?: string } {
  const bin = Bun.which("docker") ?? Bun.which("podman");
  if (!bin) return { available: false, reason: "docker not installed" };
  // Linux containers are required (a Windows-containers engine cannot run the Linux sandbox image).
  const r = Bun.spawnSync([bin, "info", "--format", "{{.OSType}}"], {
    windowsHide: true,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 8000,
  });
  if (r.exitCode !== 0) return { available: false, reason: "docker daemon is not running" };
  const os = r.stdout.toString().trim();
  return os === "linux"
    ? { available: true }
    : { available: false, reason: `docker engine runs ${os} containers, not linux` };
}

/** Host path → container path; the workspace (first writable path) is mounted at /workspace. */
export function mounts(policy: SandboxPolicy): Array<{ host: string; container: string }> {
  return policy.writable.map((w, i) => ({ host: w, container: i === 0 ? "/workspace" : `/mnt/${i}-${basename(w)}` }));
}

export function dockerArgs(policy: SandboxPolicy, cwd: string, command: string, image = DEFAULT_IMAGE): string[] {
  const m = mounts(policy);
  const inside = m.find((x) => isInside(x.host, cwd));
  const workdir = inside ? `${inside.container}${cwd.slice(inside.host.length).replace(/\\/g, "/")}` : "/workspace";
  const net = policy.network === "none" ? ["--network", "none"] : [];
  return [
    "run",
    "--rm",
    "-i",
    "--init",
    ...net,
    "--security-opt",
    "no-new-privileges",
    "--cap-drop",
    "ALL",
    ...m.flatMap((x) => ["-v", `${x.host}:${x.container}:rw`]),
    "-w",
    workdir,
    image,
    "sh",
    "-lc",
    command,
  ];
}

export class DockerSandbox implements Sandbox {
  readonly kind = "docker" as const;
  constructor(
    readonly policy: SandboxPolicy,
    private readonly image = DEFAULT_IMAGE,
  ) {}

  canWrite(path: string): boolean {
    return this.policy.writable.some((w) => isInside(w, path));
  }

  spawn(command: string, opts: ShellRunOptions): ShellProcess {
    const started = Date.now();
    const bin = Bun.which("docker") ?? Bun.which("podman") ?? "docker";
    const proc = Bun.spawn([bin, ...dockerArgs(this.policy, opts.cwd, command, this.image)], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: { ...process.env, ...opts.env },
      windowsHide: true,
    });
    let timedOut = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(proc.pid, "SIGKILL");
        }, opts.timeoutMs)
      : undefined;
    opts.signal?.addEventListener("abort", () => killTree(proc.pid, "SIGTERM"));
    const read = async (s: ReadableStream<Uint8Array>, name: "stdout" | "stderr") => {
      const dec = new TextDecoder();
      let out = "";
      for await (const c of s) {
        const t = dec.decode(c, { stream: true });
        out += t;
        opts.onOutput?.(t, name);
      }
      return out;
    };
    const exited = (async (): Promise<ShellResult> => {
      const [stdout, stderr] = await Promise.all([read(proc.stdout, "stdout"), read(proc.stderr, "stderr")]);
      const exitCode = await proc.exited;
      if (timer) clearTimeout(timer);
      return { exitCode, stdout, stderr, timedOut, durationMs: Date.now() - started };
    })();
    return { pid: proc.pid, exited, kill: (sig = "SIGTERM") => killTree(proc.pid, sig) };
  }

  run(command: string, opts: ShellRunOptions): Promise<ShellResult> {
    return this.spawn(command, opts).exited;
  }
}
