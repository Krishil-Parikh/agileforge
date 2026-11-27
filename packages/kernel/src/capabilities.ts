// Adapted from deepseek-ai/deepseek-harness@2e39e70496:.agents/notes/implemented/architecture/2026-06-13-capability-seams.md
// and the Service Definitions in vendor/deepseek-harness/packages/{shell,sandbox,fs,lsp}/*/src/index.ts — a seam is
// Service Definition / Service Provider / Consumer; each Service Definition here is a key of `Capabilities` (their
// `declare module '@deepseek-ai/cordis' { interface Context { shell: ShellExecutor } }`) — change: TypeScript
// interfaces + one registry instead of cordis `Service` subclasses. Packages that cannot import kernel (llm, memory)
// get their keys added by the composing app via `declare module "@agileforge/kernel"`.
import type { Sandbox, ShellProcess, ShellResult, ShellRunOptions } from "./types.ts";

/** ctx.shell (dsh-shell ShellExecutor): run/spawn a command — always through whatever sandbox is current. */
export interface ShellExecutor {
  /** The sandbox kind this executor confines to (dsh-shell `sandboxMode`). */
  readonly sandboxKind: Sandbox["kind"];
  spawn(command: string, opts: ShellRunOptions): ShellProcess;
  run(command: string, opts: ShellRunOptions): Promise<ShellResult>;
}

/** ctx.pty: long-running interactive processes (dev servers, REPLs); same confinement as the shell. */
export interface PtyLauncher {
  readonly sandboxKind: Sandbox["kind"];
  start(command: string, opts: ShellRunOptions): ShellProcess;
}

/** ctx.lsp (dsh-lsp): how language servers are launched — argv in, argv to spawn out. */
export interface LspLauncher {
  readonly sandboxKind: Sandbox["kind"];
  argv(command: string, args: readonly string[]): string[];
}

/** An edit strategy (hashline / string replace): the tool the model edits with. */
export interface EditStrategy {
  readonly name: string;
  readonly tool: unknown;
}

/** Registry-shaped capability: many providers, selected by name (dsh "concrete registry service"). */
export interface NamedRegistry<T> {
  register(name: string, impl: T): void;
  get(name: string): T | undefined;
  names(): string[];
}

/** Every Service Definition the kernel knows. Packages add keys by declaration merging. */
export interface Capabilities {
  sandbox: Sandbox;
  shell: ShellExecutor;
  pty: PtyLauncher;
  lsp: LspLauncher;
  edit: NamedRegistry<EditStrategy>;
}

export type CapabilityKey = keyof Capabilities;
