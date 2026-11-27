// Command palette logic (DESIGN §6.21; plan P12-04): fuzzy search over commands, agents, tasks, checkpoints and docs;
// Tab completes the current argument from the right source (agent ids, task ids, checkpoint labels, …); recent
// commands float to the top and persist in ~/.agileforge/recents.json. Pure functions so tests cover them.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { COMMAND_SPECS, type CommandSpec, matchCommand, tokenizeCommand } from "@agileforge/events";

export type PaletteKind = "command" | "agent" | "task" | "checkpoint" | "doc" | "recent";

export interface PaletteItem {
  kind: PaletteKind;
  label: string;
  detail: string;
  /** Command line the item runs (or pre-fills when it still needs arguments). */
  line: string;
  /** Needs more arguments → Enter fills the input instead of running. */
  needsArgs?: boolean;
}

export interface PaletteSources {
  agents: Array<{ id: string; role: string; status?: string }>;
  tasks: Array<{ id: string; title: string; stage: string }>;
  checkpoints: Array<{ id: string; label: string }>;
  approvals?: Array<{ id: string; title: string }>;
  projects?: Array<{ id: string; name: string }>;
}

/** Subsequence fuzzy score: higher is better, -1 = no match. Word starts and consecutive runs score extra. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase().trim();
  if (!q) return 0;
  const t = text.toLowerCase();
  if (t.startsWith(q)) return 1000 - t.length;
  let score = 0;
  let ti = 0;
  let run = 0;
  for (const ch of q) {
    if (ch === " ") continue;
    const at = t.indexOf(ch, ti);
    if (at < 0) return -1;
    run = at === ti ? run + 1 : 0;
    const wordStart = at === 0 || /[\s/_-]/.test(t[at - 1]!);
    score += 10 + run * 5 + (wordStart ? 8 : 0) - Math.min(9, at - ti);
    ti = at + 1;
  }
  return score;
}

export function paletteItems(src: PaletteSources, recents: string[] = []): PaletteItem[] {
  const cmds = COMMAND_SPECS.map(
    (c): PaletteItem => ({
      kind: "command",
      label: `/${c.name}${c.args ? ` ${c.args}` : ""}`,
      detail: c.summary,
      line: `/${c.name}`,
      ...(c.args && !c.args.startsWith("[") ? { needsArgs: true } : {}),
    }),
  );
  return [
    ...recents.slice(0, 5).map((r): PaletteItem => ({ kind: "recent", label: r, detail: "recent", line: r })),
    ...cmds,
    ...src.agents.map(
      (a): PaletteItem => ({
        kind: "agent",
        label: a.id,
        detail: `${a.role}${a.status ? ` · ${a.status}` : ""}`,
        line: `:${a.id} `,
        needsArgs: true,
      }),
    ),
    ...src.tasks.map(
      (t): PaletteItem => ({ kind: "task", label: `${t.id} ${t.title}`, detail: t.stage, line: `/retry ${t.id}` }),
    ),
    ...src.checkpoints.map(
      (c): PaletteItem => ({ kind: "checkpoint", label: c.label, detail: c.id, line: `/restart ${c.id}` }),
    ),
    ...["prd", "ta", "design"].map(
      (d): PaletteItem => ({ kind: "doc", label: d.toUpperCase(), detail: "document", line: `/docs open ${d}` }),
    ),
  ];
}

/** Top matches for the query (recents first on an empty query). */
export function searchPalette(items: PaletteItem[], query: string, limit = 12): PaletteItem[] {
  if (!query.trim()) return items.slice(0, limit);
  return items
    .map((it) => ({ it, s: Math.max(fuzzyScore(query, it.label), fuzzyScore(query, it.detail) - 20) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.it);
}

const MODES = ["planning", "development", "debugging", "review", "integration", "tool_failure", "meeting"];
const TOPICS = ["debugging", "architecture", "security", "performance"];

function candidates(kind: NonNullable<CommandSpec["complete"]>[number], src: PaletteSources): string[] {
  switch (kind) {
    case "agent":
      return src.agents.map((a) => a.id);
    case "task":
      return src.tasks.map((t) => t.id);
    case "checkpoint":
      return src.checkpoints.map((c) => c.id);
    case "approval":
      return (src.approvals ?? []).map((a) => a.id);
    case "project":
      return (src.projects ?? []).map((p) => p.name);
    case "doc":
      return ["prd", "ta", "design"];
    case "mode":
      return MODES;
    case "topic":
      return TOPICS;
    case "scope":
      return ["project", "sprint", "advisor"];
  }
}

/**
 * Tab completion of the argument being typed: `/reassign T-` → `/reassign T-014 `. Completes the command name itself
 * when no command matches yet. Returns the line unchanged when nothing (or more than one thing) fits.
 */
export function completeLine(line: string, src: PaletteSources): string {
  const raw = line.replace(/^\//, "");
  const endsWithSpace = /\s$/.test(raw);
  const tokens = tokenizeCommand(raw);
  const hit = matchCommand(tokens);
  if (!hit) {
    const prefix = raw.trim();
    const names = COMMAND_SPECS.map((c) => c.name).filter((n) => n.startsWith(prefix));
    return names.length === 1 ? `/${names[0]} ` : line;
  }
  const argIndex = endsWithSpace ? hit.args.length : Math.max(0, hit.args.length - 1);
  const kind = hit.spec.complete?.[argIndex];
  if (!kind) return line;
  const partial = endsWithSpace ? "" : (hit.args[argIndex] ?? "");
  const opts = candidates(kind, src).filter((c) => c.toLowerCase().startsWith(partial.toLowerCase()));
  if (opts.length !== 1) return line;
  const done = [...hit.args.slice(0, argIndex), opts[0]!];
  return `/${hit.spec.name} ${done.join(" ")} `;
}

export const RECENTS_FILE = join(homedir(), ".agileforge", "recents.json");

export function loadRecents(file = RECENTS_FILE): string[] {
  try {
    return existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as string[]).filter((x) => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

export function pushRecent(line: string, file = RECENTS_FILE, max = 20): string[] {
  const next = [line, ...loadRecents(file).filter((x) => x !== line)].slice(0, max);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next), "utf8");
  } catch {}
  return next;
}
