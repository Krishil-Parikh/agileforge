// Thin git CLI wrapper (TA §8.9: prefer the CLI via execFile for worktrees and merge-tree).
// Note: avoid `^{commit}` — MSYS git on Windows brace-expands it; `^0` peels to the commit the same way.
import { buildNonInteractiveEnv } from "./non-interactive-env.ts";

export interface GitResult {
  code: number;
  out: string;
  err: string;
}

export class GitError extends Error {
  constructor(
    readonly args: string[],
    readonly result: GitResult,
  ) {
    super(`git ${args.join(" ")} failed (${result.code}): ${(result.err || result.out).trim().slice(0, 800)}`);
  }
}

const IDENTITY = ["-c", "user.name=agileforge", "-c", "user.email=agileforge@local", "-c", "commit.gpgsign=false"];

export function gitRaw(cwd: string, args: string[], env: Record<string, string> = {}, input?: string): GitResult {
  const p = Bun.spawnSync(["git", ...IDENTITY, ...args], {
    windowsHide: true,
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    // oh-my-pi's non-interactive env: no editor (rebase/merge messages), pager, credential prompt or dialog can
    // block the daemon; the locale is pinned so git's messages parse the same on every machine.
    env: { ...process.env, ...buildNonInteractiveEnv(env, { baseEnv: process.env }) },
    ...(input !== undefined ? { stdin: new TextEncoder().encode(input) } : {}),
  });
  return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() };
}

export function git(cwd: string, args: string[], env?: Record<string, string>, input?: string): string {
  const r = gitRaw(cwd, args, env, input);
  if (r.code !== 0) throw new GitError(args, r);
  return r.out.trim();
}

export const revParse = (cwd: string, ref: string) => git(cwd, ["rev-parse", "--verify", `${ref}^0`]);

export function tryRevParse(cwd: string, ref: string): string | null {
  const r = gitRaw(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^0`]);
  return r.code === 0 ? r.out.trim() : null;
}

export function isRepo(cwd: string): boolean {
  return gitRaw(cwd, ["rev-parse", "--git-dir"]).code === 0;
}

export function defaultBranch(cwd: string): string {
  const remote = gitRaw(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (remote.code === 0) return remote.out.trim().replace(/^origin\//, "");
  const head = gitRaw(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return head.code === 0 ? head.out.trim() : "main";
}

/** Commits ahead/behind between two refs. */
export function aheadBehind(cwd: string, a: string, b: string): { ahead: number; behind: number } {
  const [behind, ahead] = git(cwd, ["rev-list", "--left-right", "--count", `${b}...${a}`])
    .split(/\s+/)
    .map(Number);
  return { ahead: ahead ?? 0, behind: behind ?? 0 };
}

export function log(
  cwd: string,
  ref: string,
  n = 20,
): Array<{ sha: string; subject: string; author: string; ts: number; body: string }> {
  const out = git(cwd, ["log", `-n${n}`, "--format=%H%x1f%s%x1f%an%x1f%ct%x1f%b%x1e", ref]);
  return out
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha, subject, author, ts, body] = r.split("\x1f");
      return { sha: sha!, subject: subject!, author: author!, ts: Number(ts) * 1000, body: body ?? "" };
    });
}
