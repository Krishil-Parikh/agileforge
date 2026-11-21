// Capability interfaces (TA §8.5 pattern from deepseek-harness): tools ask for `shell`/`fs`/`sandbox`
// and never construct them, so swapping the sandbox moves shell execution with it.

export interface ShellRunOptions {
  cwd: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Streamed output chunks. */
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
  stdin?: string;
}

export interface ShellResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface ShellProcess {
  pid: number | undefined;
  exited: Promise<ShellResult>;
  kill(signal?: "SIGTERM" | "SIGKILL"): void;
}

/** Filesystem/network policy a sandbox enforces (TA §22.1). */
export interface SandboxPolicy {
  writable: string[];
  readable?: string[];
  denyRead: string[];
  network: { allow: string[] } | "none" | "all";
}

export interface Sandbox {
  readonly kind: "srt" | "docker" | "none";
  /** Human-facing warning when the sandbox provides no isolation. */
  readonly warning?: string;
  spawn(command: string, opts: ShellRunOptions): ShellProcess;
  run(command: string, opts: ShellRunOptions): Promise<ShellResult>;
  /** True if a write to `path` is allowed by this sandbox's policy (checked before fs tools write). */
  canWrite(path: string): boolean;
  readonly policy: SandboxPolicy;
}

export interface Capabilities {
  sandbox: Sandbox;
}
