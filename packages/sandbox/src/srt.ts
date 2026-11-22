// `srt` adapter: Anthropic sandbox-runtime (Apache-2.0; source vendored in vendor/sandbox-runtime, runtime from the
// published package for its prebuilt srt-win.exe / seccomp helpers). OS-level filesystem + network restrictions:
// bubblewrap on Linux, seatbelt on macOS, srt-win (dedicated account + WFP fence) on Windows (TA §22.1).

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Sandbox, SandboxPolicy, ShellProcess, ShellResult, ShellRunOptions } from "@agileforge/kernel";
import { killTree, shellArgv } from "./none.ts";
import { isInside } from "./paths.ts";

type SrtModule = {
  SandboxManager: {
    isSupportedPlatform(): boolean;
    initialize(config: unknown, ask?: unknown): Promise<void>;
    wrapWithSandbox(command: string, ...rest: unknown[]): Promise<string>;
    annotateStderrWithSandboxFailures?(key: string, stderr: string): string;
    checkDependenciesAsync?(): Promise<{ errors: string[]; warnings: string[] }>;
    checkDependencies?(): { errors: string[]; warnings: string[] };
    reset(): Promise<void>;
  };
  VENDORED_SRT_WIN_EXE?: string;
  checkWindowsSandboxStatusAsync?(opts: unknown): Promise<{ user: { provisioned: boolean } }>;
  installWindowsSandboxAsync?(opts?: unknown): Promise<unknown>;
};

const PKG = "@anthropic-ai/sandbox-runtime";
let mod: SrtModule | null = null;
async function load(): Promise<SrtModule> {
  mod ??= (await import(PKG)) as SrtModule;
  return mod;
}

/** Default network allow-list: package registries and git hosts. Model providers are reached via the daemon proxy. */
export const DEFAULT_ALLOWED_DOMAINS = [
  "registry.npmjs.org",
  "*.npmjs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "github.com",
  "*.githubusercontent.com",
  "crates.io",
  "static.crates.io",
  "proxy.golang.org",
  "bun.sh",
];

export function srtConfig(policy: SandboxPolicy, windowsExe?: string) {
  return {
    network:
      policy.network === "all"
        ? { allowedDomains: ["*"], deniedDomains: [], allowLocalBinding: true }
        : policy.network === "none"
          ? { allowedDomains: [], deniedDomains: [], allowLocalBinding: true }
          : { allowedDomains: policy.network.allow, deniedDomains: [], allowLocalBinding: true },
    filesystem: {
      denyRead: policy.denyRead,
      allowWrite: policy.writable,
      denyWrite: [".env", ".env.*", "**/.git/hooks/**"],
    },
    ...(process.platform === "win32" && windowsExe
      ? { windows: { backend: "srt-win", srtWin: { path: windowsExe } } }
      : {}),
  };
}

export interface SrtAvailability {
  available: boolean;
  reason?: string;
  /** Windows: the one-time elevated `windows-install` has not been run. */
  needsInstall?: boolean;
}

export async function srtAvailability(): Promise<SrtAvailability> {
  let m: SrtModule;
  try {
    m = await load();
  } catch (e) {
    return { available: false, reason: `sandbox-runtime not installed: ${String(e)}` };
  }
  if (!m.SandboxManager.isSupportedPlatform())
    return { available: false, reason: `unsupported platform ${process.platform}` };
  if (process.platform === "win32") {
    try {
      const st = await m.checkWindowsSandboxStatusAsync?.({ srtWin: { exe: m.VENDORED_SRT_WIN_EXE, prependArgs: [] } });
      if (!st?.user.provisioned) {
        return {
          available: false,
          needsInstall: true,
          reason: "Windows sandbox account not provisioned (run the one-time elevated install)",
        };
      }
    } catch (e) {
      return { available: false, reason: `srt-win status failed: ${String(e).slice(0, 200)}` };
    }
    return { available: true };
  }
  const deps = (await m.SandboxManager.checkDependenciesAsync?.()) ?? m.SandboxManager.checkDependencies?.();
  if (deps?.errors.length) return { available: false, reason: deps.errors.join("; ") };
  // Dependencies present is not enough: e.g. Ubuntu 24.04's AppArmor userns restriction makes bubblewrap fail at
  // runtime. Run a real command once; if it can't run, srt is unavailable and selection falls back (fail soft).
  const probe = await probeSrt();
  return probe.ok ? { available: true } : { available: false, reason: `srt probe failed: ${probe.detail}` };
}

let probed: { ok: boolean; detail: string } | null = null;

/** Runs `echo ok` inside srt with a throwaway policy (cached per process). */
export async function probeSrt(): Promise<{ ok: boolean; detail: string }> {
  if (probed) return probed;
  const dir = mkdtempSync(join(tmpdir(), "af-srt-probe-"));
  try {
    const r = await new SrtSandbox({ writable: [dir], denyRead: [], network: "none" }).run(
      `echo ok > "${join(dir, "p")}" && echo ok`,
      {
        cwd: dir,
        timeoutMs: 20_000,
      },
    );
    probed = {
      ok: r.exitCode === 0 && r.stdout.includes("ok"),
      detail: `${r.exitCode} ${r.stderr.trim().slice(0, 300)}`,
    };
  } catch (e) {
    probed = { ok: false, detail: String(e).slice(0, 300) };
  }
  return probed;
}

/** Windows one-time elevated install (shows a UAC prompt). Only ever called after an `env_install` approval. */
export async function installWindowsSrt(): Promise<unknown> {
  const m = await load();
  if (!m.installWindowsSandboxAsync) throw new Error("this sandbox-runtime build has no Windows installer");
  return m.installWindowsSandboxAsync({ srtWin: { exe: m.VENDORED_SRT_WIN_EXE, prependArgs: [] } });
}

export class SrtSandbox implements Sandbox {
  readonly kind = "srt" as const;
  private ready: Promise<void>;

  constructor(readonly policy: SandboxPolicy) {
    this.ready = (async () => {
      const m = await load();
      // SandboxManager is a per-process singleton; a worker re-initialises it for each task's worktree.
      await m.SandboxManager.reset().catch(() => undefined);
      await m.SandboxManager.initialize(srtConfig(policy, m.VENDORED_SRT_WIN_EXE));
    })();
  }

  canWrite(path: string): boolean {
    return this.policy.writable.some((w) => isInside(w, path));
  }

  spawn(command: string, opts: ShellRunOptions): ShellProcess {
    const started = Date.now();
    let pid: number | undefined;
    let killer: (sig: "SIGTERM" | "SIGKILL") => void = () => {};
    const exited = (async (): Promise<ShellResult> => {
      await this.ready;
      const m = await load();
      const wrapped = await m.SandboxManager.wrapWithSandbox(command);
      const proc = Bun.spawn(shellArgv(wrapped), {
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env },
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      pid = proc.pid;
      killer = (sig) => killTree(proc.pid, sig);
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
      const [stdout, stderrRaw] = await Promise.all([read(proc.stdout, "stdout"), read(proc.stderr, "stderr")]);
      const exitCode = await proc.exited;
      if (timer) clearTimeout(timer);
      const stderr = m.SandboxManager.annotateStderrWithSandboxFailures?.(wrapped, stderrRaw) ?? stderrRaw;
      return { exitCode, stdout, stderr, timedOut, durationMs: Date.now() - started };
    })();
    return {
      get pid() {
        return pid;
      },
      exited,
      kill: (sig = "SIGTERM") => killer(sig),
    };
  }

  run(command: string, opts: ShellRunOptions): Promise<ShellResult> {
    return this.spawn(command, opts).exited;
  }
}
