// Project instructions loader (TA §10.4 "[project instructions]", plan P8-01).
// Adapted from earendil-works/pi@780bf31fca:packages/coding-agent/src/core/resource-loader.ts
// (loadContextFileFromDir + loadProjectContextFiles) — kept: candidate order AGENTS.override.md > AGENTS.md >
// AGENTS.MD > CLAUDE.md > CLAUDE.MD, BOM stripping, global file first then ancestors outermost-first, de-dup by path.
// Changed: the ancestor walk stops at `root` (the worktree / repo root) so a worktree never picks up files from the
// user's home, which also makes pi's linked-worktree shadowing check unnecessary; AgileForge's
// `.agileforge/instructions.md` is an extra candidate; output is size-capped for the cache-stable prefix.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export const CONTEXT_FILE_CANDIDATES = [
  "AGENTS.override.md",
  "AGENTS.md",
  "AGENTS.MD",
  "CLAUDE.md",
  "CLAUDE.MD",
  ".agileforge/instructions.md",
];

export interface ContextFile {
  path: string;
  content: string;
}

export function loadContextFileFromDir(dir: string): ContextFile | null {
  for (const f of CONTEXT_FILE_CANDIDATES) {
    const p = join(dir, f);
    try {
      if (existsSync(p) && statSync(p).isFile()) return { path: p, content: readFileSync(p, "utf8").replace(/^﻿/, "") };
    } catch {
      // unreadable: try the next candidate
    }
  }
  return null;
}

const within = (root: string, p: string) => {
  const r = relative(root, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/** Global (`agentDir`) file first, then `root` … `cwd` (outermost first). */
export function loadProjectContextFiles(opts: { cwd: string; root?: string; agentDir?: string }): ContextFile[] {
  const cwd = resolve(opts.cwd);
  const root = resolve(opts.root ?? opts.cwd);
  const out: ContextFile[] = [];
  const seen = new Set<string>();
  if (opts.agentDir) {
    const g = loadContextFileFromDir(resolve(opts.agentDir));
    if (g) {
      out.push(g);
      seen.add(g.path);
    }
  }
  const ancestors: ContextFile[] = [];
  for (let dir = cwd; within(root, dir); ) {
    const f = loadContextFileFromDir(dir);
    if (f && !seen.has(f.path)) {
      ancestors.unshift(f);
      seen.add(f.path);
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return [...out, ...ancestors];
}

/** Rendered block for the prompt prefix (stable across turns: only changes when the files change). */
export function projectInstructions(repo: string, opts: { agentDir?: string; maxChars?: number } = {}): string {
  const files = loadProjectContextFiles({
    cwd: repo,
    root: repo,
    ...(opts.agentDir ? { agentDir: opts.agentDir } : {}),
  });
  if (!files.length) return "";
  let budget = opts.maxChars ?? 8000;
  const parts: string[] = [];
  for (const f of files) {
    if (budget <= 0) break;
    const body = f.content.trim().slice(0, budget);
    budget -= body.length;
    parts.push(`Project instructions (${relative(repo, f.path).replace(/\\/g, "/") || f.path}):\n${body}`);
  }
  return parts.join("\n\n");
}
