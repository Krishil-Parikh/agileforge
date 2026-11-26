// Merge-conflict helpers + the integration-mode flow (plan P10-13; TA §17.2 "rebase onto integrated, resolve
// (integration mode), request_merge again").
// Conflict scanning is adapted from can1357/oh-my-pi@2843591798:packages/coding-agent/src/tools/conflict-detect.ts
// (marker constants, scanConflictLines, matchMarker, stripTrailingCr — copied unchanged) with the ConflictBlock type
// from packages/tui/src/tools/conflict-detect.ts. The conflict:// URI registry and read-tool integration are not
// used: AgileForge agents edit the files directly and then call integration_continue.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gitRaw, revParse } from "./git.ts";
import { isAncestor } from "./rebase.ts";
import { isDirty, rebaseInProgress } from "./worktrees.ts";

export interface ConflictBlock {
  startLine: number;
  separatorLine: number;
  endLine: number;
  baseLine?: number;
  oursLabel?: string;
  baseLabel?: string;
  theirsLabel?: string;
  oursLines: string[];
  baseLines?: string[];
  theirsLines: string[];
}

const OURS_PREFIX = "<<<<<<<";
const BASE_PREFIX = "|||||||";
const SEPARATOR = "=======";
const THEIRS_PREFIX = ">>>>>>>";

/**
 * Scan an already-collected array of file lines for completed conflict
 * blocks. `firstLineNumber` is the 1-indexed line number of `lines[0]`
 * (so a windowed read starting at line 200 passes `firstLineNumber: 200`).
 *
 * Only fully-closed blocks (opener + separator + closer all present in
 * the window) are returned. A block whose closer is past the window's
 * tail is dropped — the agent will see the open marker and can widen
 * the read.
 */
export function scanConflictLines(lines: readonly string[], firstLineNumber: number): ConflictBlock[] {
  const blocks: ConflictBlock[] = [];
  let phase: "idle" | "ours" | "base" | "theirs" = "idle";
  let partial: {
    startLine: number;
    oursLabel?: string;
    oursLines: string[];
    baseLine?: number;
    baseLabel?: string;
    baseLines?: string[];
    separatorLine?: number;
    theirsLines?: string[];
  } | null = null;

  for (let i = 0; i < lines.length; i++) {
    // Strip a trailing \r so CRLF checkouts match the same markers; stored
    // section lines are LF-normalized (splice re-applies \r on write).
    const line = stripTrailingCr(lines[i]!);
    const ln = firstLineNumber + i;

    const oursLabel = matchMarker(line, OURS_PREFIX);
    if (oursLabel !== null) {
      partial = { startLine: ln, oursLabel: oursLabel || undefined, oursLines: [] };
      phase = "ours";
      continue;
    }

    if (phase === "idle" || partial === null) continue;

    const baseLabel = matchMarker(line, BASE_PREFIX);
    if (baseLabel !== null) {
      if (phase !== "ours") {
        partial = null;
        phase = "idle";
        continue;
      }
      partial.baseLine = ln;
      partial.baseLabel = baseLabel || undefined;
      partial.baseLines = [];
      phase = "base";
      continue;
    }

    if (line === SEPARATOR) {
      if (phase === "ours" || phase === "base") {
        partial.separatorLine = ln;
        partial.theirsLines = [];
        phase = "theirs";
      } else {
        partial = null;
        phase = "idle";
      }
      continue;
    }

    const theirsLabel = matchMarker(line, THEIRS_PREFIX);
    if (theirsLabel !== null) {
      if (phase === "theirs" && partial.separatorLine !== undefined && partial.theirsLines) {
        blocks.push({
          startLine: partial.startLine,
          separatorLine: partial.separatorLine,
          endLine: ln,
          baseLine: partial.baseLine,
          oursLabel: partial.oursLabel,
          baseLabel: partial.baseLabel,
          theirsLabel: theirsLabel || undefined,
          oursLines: partial.oursLines,
          baseLines: partial.baseLines,
          theirsLines: partial.theirsLines,
        });
      }
      partial = null;
      phase = "idle";
      continue;
    }

    if (phase === "ours") partial.oursLines.push(line);
    else if (phase === "base" && partial.baseLines) partial.baseLines.push(line);
    else if (phase === "theirs" && partial.theirsLines) partial.theirsLines.push(line);
  }

  return blocks;
}

function matchMarker(line: string, prefix: string): string | null {
  if (!line.startsWith(prefix)) return null;
  if (line.length === prefix.length) return "";
  if (line.charCodeAt(prefix.length) !== 32 /* space */) return null;
  return line.slice(prefix.length + 1);
}

function stripTrailingCr(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

// Integration mode (AgileForge): a rebase that stops on conflicts is LEFT in progress with markers in the files,
// so the agent resolves them in its worktree; `continueIntegration` refuses while markers remain, then stages and
// continues the rebase (which may stop again on the next commit). Nothing here force-resolves a side.
// ============================================================================================================

export interface ConflictFile {
  path: string;
  blocks: ConflictBlock[];
}

export type IntegrationState =
  | { status: "up_to_date" | "rebased"; head: string }
  | { status: "conflicts"; onto: string; files: ConflictFile[] }
  | { status: "unresolved"; files: ConflictFile[] }
  | { status: "dirty"; files: string[] };

/** True while a rebase is stopped in this worktree. */
export const isRebasing = rebaseInProgress;

const unmerged = (worktree: string) =>
  gitRaw(worktree, ["diff", "--name-only", "--diff-filter=U"])
    .out.split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

/** Conflict blocks still present in the given files (empty list = resolved). */
export function scanFiles(worktree: string, files: string[]): ConflictFile[] {
  const out: ConflictFile[] = [];
  for (const path of files) {
    const abs = join(worktree, path);
    if (!existsSync(abs)) continue;
    const blocks = scanConflictLines(readFileSync(abs, "utf8").split("\n"), 1);
    if (blocks.length) out.push({ path, blocks });
  }
  return out;
}

function stopped(worktree: string, onto: string): IntegrationState {
  const files = unmerged(worktree);
  const scanned = scanFiles(worktree, files);
  // Unmerged without markers (delete/modify, binary): still a conflict for the agent, reported with no blocks.
  for (const f of files) if (!scanned.some((s) => s.path === f)) scanned.push({ path: f, blocks: [] });
  return { status: "conflicts", onto, files: scanned };
}

/** Rebase onto `onto`, leaving any conflict in place for the agent (integration mode). */
export function startIntegration(worktree: string, onto: string): IntegrationState {
  if (isRebasing(worktree)) return stopped(worktree, revParse(worktree, onto)); // already mid-integration
  const ontoSha = revParse(worktree, onto);
  const head = revParse(worktree, "HEAD");
  if (isAncestor(worktree, ontoSha, head)) return { status: "up_to_date", head };
  const dirty = isDirty(worktree);
  if (dirty.length) return { status: "dirty", files: dirty };
  const r = gitRaw(worktree, ["rebase", "--no-autostash", ontoSha]);
  if (r.code === 0) return { status: "rebased", head: revParse(worktree, "HEAD") };
  return stopped(worktree, ontoSha);
}

/** After the agent edited the files: refuse while markers remain, else stage and continue the rebase. */
export function continueIntegration(worktree: string): IntegrationState {
  if (!isRebasing(worktree)) return { status: "rebased", head: revParse(worktree, "HEAD") };
  const files = unmerged(worktree);
  const left = scanFiles(worktree, files);
  if (left.length) return { status: "unresolved", files: left };
  for (let step = 0; step < 100; step++) {
    gitRaw(worktree, ["add", "-A"]);
    // An empty step (the resolution matched integrated exactly) is skipped instead of failing the rebase.
    const staged = gitRaw(worktree, ["diff", "--cached", "--quiet"]).code !== 0;
    const r = staged ? gitRaw(worktree, ["rebase", "--continue"]) : gitRaw(worktree, ["rebase", "--skip"]);
    if (r.code === 0 && !isRebasing(worktree)) return { status: "rebased", head: revParse(worktree, "HEAD") };
    if (unmerged(worktree).length) return stopped(worktree, ""); // the next commit conflicts too
  }
  return { status: "unresolved", files: [] };
}

export function abortIntegration(worktree: string): void {
  if (isRebasing(worktree)) gitRaw(worktree, ["rebase", "--abort"]);
}

/** Conflict report for the agent: each block with both sides (TA §17.2 "conflict report (files, hunks)"). */
export function formatConflictReport(files: ConflictFile[], maxLines = 40): string {
  const out: string[] = [];
  for (const f of files) {
    if (!f.blocks.length) {
      out.push(`${f.path}: conflicted (no text markers — e.g. deleted on one side); decide and stage it`);
      continue;
    }
    for (const b of f.blocks) {
      out.push(`${f.path}:${b.startLine}-${b.endLine}`);
      const side = (label: string, lines: string[]) => {
        out.push(`  ${label}:`);
        for (const l of lines.slice(0, maxLines)) out.push(`    ${l}`);
        if (lines.length > maxLines) out.push(`    … ${lines.length - maxLines} more line(s)`);
      };
      side(`ours (integrated${b.oursLabel ? `, ${b.oursLabel}` : ""})`, b.oursLines);
      if (b.baseLines) side("base", b.baseLines);
      side(`theirs (your commit${b.theirsLabel ? `, ${b.theirsLabel}` : ""})`, b.theirsLines);
    }
  }
  return out.join("\n");
}
