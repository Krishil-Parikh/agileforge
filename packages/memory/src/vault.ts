// .team-memory vault (TA §13.3): skeleton, index.md/hot.md generators, zero-LLM linter, and (re)indexing into
// project_memory.sqlite.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import { chunkMarkdown } from "./chunk.ts";
import { parseNote, serializeNote, wikiLinks } from "./frontmatter.ts";
import type { MemoryStore } from "./store.ts";

export const VAULT_DIRS = ["docs", "decisions", "contracts", "sprints", "datasets", "graph", "sources"] as const;
export const LIMITS = { index: 80, hot: 120, constraints: 50 } as const;
const GENERATED = new Set(["index.md", "hot.md"]);

const posix = (p: string) => p.split(sep).join("/");

export function ensureVault(dir: string, init: { problemStatement?: string; constraints?: string[] } = {}): void {
  for (const d of VAULT_DIRS) mkdirSync(join(dir, d), { recursive: true });
  const c = join(dir, "constraints.md");
  if (!existsSync(c))
    writeFileSync(
      c,
      serializeNote(
        { id: "constraints", type: "constraints", provenance: "sme_input" },
        `# Constraints\n\n${(init.constraints ?? []).map((x) => `- ${x}`).join("\n") || "_none yet_"}`,
      ),
    );
  const ps = join(dir, "docs", "problem-statement.md");
  if (init.problemStatement && !existsSync(ps))
    writeFileSync(
      ps,
      serializeNote(
        { id: "problem-statement", type: "doc", provenance: "sme_input", title: "Problem statement" },
        `# Problem statement\n\n${init.problemStatement}`,
      ),
    );
}

/** Every markdown note in the vault (vault-relative posix paths), excluding graph JSON and binary sources. */
export function listNotes(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== "versions" && e.name !== "originals" && !e.name.startsWith(".")) walk(p);
      } else if (extname(e.name) === ".md") out.push(posix(relative(dir, p)));
    }
  };
  walk(dir);
  return out.sort();
}

const noteKey = (path: string) => basename(path, ".md").toLowerCase();

export interface NoteInfo {
  path: string;
  id: string;
  type: string;
  status: string;
  title: string;
  links: string[];
  lines: number;
  mtime: number;
  hasFrontmatter: boolean;
}

export function readNoteInfo(dir: string, path: string): NoteInfo {
  const text = readFileSync(join(dir, path), "utf8");
  const { meta, body } = parseNote(text);
  const h1 = /^#\s+(.+)$/m.exec(body)?.[1];
  return {
    path,
    id: String(meta?.id ?? noteKey(path)),
    type: String(meta?.type ?? path.split("/")[0] ?? "note"),
    status: String(meta?.status ?? "active"),
    title: String(meta?.title ?? h1 ?? basename(path, ".md")),
    links: [...new Set([...wikiLinks(body), ...((meta?.links as string[] | undefined) ?? []).flatMap(wikiLinks)])],
    lines: text.split("\n").length,
    mtime: statSync(join(dir, path)).mtimeMs,
    hasFrontmatter: !!meta,
  };
}

/** index.md: one line per note grouped by folder, capped at 80 lines (most recent first inside a group). */
export function generateIndex(dir: string): string {
  const notes = listNotes(dir)
    .filter((p) => !GENERATED.has(p))
    .map((p) => readNoteInfo(dir, p));
  const groups = new Map<string, NoteInfo[]>();
  for (const n of notes) {
    const g = n.path.includes("/") ? n.path.split("/")[0]! : "(root)";
    groups.set(g, [...(groups.get(g) ?? []), n]);
  }
  const lines = ["# Vault index", "", "_Generated. Do not edit._", ""];
  const budget = LIMITS.index - lines.length - groups.size * 2;
  const per = Math.max(2, Math.floor(budget / Math.max(1, groups.size)));
  for (const [g, list] of [...groups].sort()) {
    lines.push(`## ${g}`);
    const sorted = list.sort((a, b) => b.mtime - a.mtime);
    for (const n of sorted.slice(0, per))
      lines.push(`- [[${basename(n.path, ".md")}]] ${n.title}${n.status !== "active" ? ` (${n.status})` : ""}`);
    if (sorted.length > per) lines.push(`- … ${sorted.length - per} more`);
    lines.push("");
  }
  return `${lines.slice(0, LIMITS.index).join("\n").trimEnd()}\n`;
}

/**
 * hot.md: the most important facts, always in context. Ranked by: constraints/contracts/decisions first,
 * then how many notes link to each note, then recency. Each entry is the note's first meaningful line.
 */
export function generateHot(dir: string, max = 20): string {
  const notes = listNotes(dir)
    .filter((p) => !GENERATED.has(p) && p !== "constraints.md")
    .map((p) => readNoteInfo(dir, p))
    .filter((n) => n.status === "active");
  const inbound = new Map<string, number>();
  for (const n of notes) for (const l of n.links) inbound.set(l.toLowerCase(), (inbound.get(l.toLowerCase()) ?? 0) + 1);
  const weight = (n: NoteInfo) =>
    ({ contract: 30, decision: 25, doc: 15, dataset: 10, graph: 8 })[n.type] ??
    (n.path.startsWith("contracts/") ? 30 : n.path.startsWith("decisions/") ? 25 : 0);
  const ranked = notes
    .map((n) => ({ n, s: weight(n) + 5 * (inbound.get(noteKey(n.path)) ?? 0) + n.mtime / 1e13 }))
    .sort((a, b) => b.s - a.s)
    .slice(0, max);
  const lines = ["# Hot facts", "", "_Generated. Top facts, always in context._", ""];
  for (const { n } of ranked) {
    const body = parseNote(readFileSync(join(dir, n.path), "utf8")).body;
    const fact =
      body
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith("#") && !l.startsWith("_") && !l.startsWith("|") && !l.startsWith("```")) ?? "";
    lines.push(`- **${n.title}** ([[${basename(n.path, ".md")}]]): ${fact.slice(0, 200)}`);
  }
  return `${lines.slice(0, LIMITS.hot).join("\n")}\n`;
}

export function writeGenerated(dir: string): { index: string; hot: string } {
  const index = generateIndex(dir);
  const hot = generateHot(dir);
  writeFileSync(join(dir, "index.md"), index);
  writeFileSync(join(dir, "hot.md"), hot);
  return { index, hot };
}

export interface LintIssue {
  path: string;
  rule: "dead_link" | "unreachable" | "missing_frontmatter" | "size_cap";
  message: string;
}

/** Zero-LLM vault linter (TA §13.3): dead [[links]], notes index.md doesn't reach, missing frontmatter, caps. */
export function lintVault(dir: string): LintIssue[] {
  const paths = listNotes(dir);
  const keys = new Set(paths.map(noteKey));
  const issues: LintIssue[] = [];
  const infos = paths.map((p) => readNoteInfo(dir, p));
  for (const n of infos) {
    for (const l of n.links)
      if (!keys.has(l.toLowerCase().replace(/\.md$/, "")))
        issues.push({ path: n.path, rule: "dead_link", message: `[[${l}]] does not resolve` });
    if (!n.hasFrontmatter && !GENERATED.has(n.path))
      issues.push({ path: n.path, rule: "missing_frontmatter", message: "note has no YAML frontmatter" });
  }
  const cap = (file: string, limit: number) => {
    const n = infos.find((i) => i.path === file);
    if (n && n.lines > limit + 1)
      issues.push({ path: file, rule: "size_cap", message: `${n.lines} lines (cap ${limit})` });
  };
  cap("hot.md", LIMITS.hot);
  cap("index.md", LIMITS.index);
  cap("constraints.md", LIMITS.constraints);
  // Reachability: BFS over links from index.md (plus the always-in-context roots).
  const byKey = new Map(infos.map((i) => [noteKey(i.path), i]));
  if (byKey.has("index")) {
    const seen = new Set(["index", "hot", "constraints"]);
    const queue = ["index", "hot", "constraints"];
    while (queue.length) {
      const k = queue.shift()!;
      for (const l of byKey.get(k)?.links ?? []) {
        const lk = l.toLowerCase();
        if (!seen.has(lk) && byKey.has(lk)) {
          seen.add(lk);
          queue.push(lk);
        }
      }
    }
    for (const i of infos)
      if (!seen.has(noteKey(i.path)) && !i.path.startsWith("sources/"))
        issues.push({ path: i.path, rule: "unreachable", message: "not reachable from index.md" });
  }
  return issues;
}

/** (Re)index one vault note into the memory store; returns the chunk count. */
export function indexNote(store: MemoryStore, dir: string, path: string): number {
  const full = join(dir, path);
  if (!existsSync(full)) {
    store.deleteNote(path);
    return 0;
  }
  const { meta, body } = parseNote(readFileSync(full, "utf8"));
  const info = readNoteInfo(dir, path);
  const chunks = chunkMarkdown(body, { title: info.title }).map((c, i) => ({
    id: `${path}#${i}`,
    heading: c.heading || info.title,
    text: c.text,
    tokens: c.tokens,
    kind: String(meta?.type ?? info.type),
    status: String(meta?.status ?? "active"),
    updatedAt: info.mtime,
  }));
  store.replaceNote(path, chunks);
  return chunks.length;
}

/** Re-index the whole vault; drops chunks for notes that no longer exist. */
export function indexVault(store: MemoryStore, dir: string): { notes: number; chunks: number } {
  const paths = listNotes(dir);
  let chunks = 0;
  for (const p of paths) chunks += indexNote(store, dir, p);
  for (const old of store.notes()) if (!paths.includes(old)) store.deleteNote(old);
  return { notes: paths.length, chunks };
}
