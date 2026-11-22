// Read-only and write fs tools: read, list, glob, grep, write.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { unifiedDiff } from "./diff.ts";
import { fileTag, numbered } from "./edit/hashline.ts";
import { guardWrite } from "./guard.ts";
import { rel, resolveIn } from "./paths.ts";

export { guardWrite };

import { MAX_BYTES, MAX_LINES } from "./truncate.ts";
import { defineTool, type ToolContext, ToolError } from "./types.ts";

const IGNORED = new Set([
  ".git",
  "node_modules",
  ".agileforge",
  "dist",
  "build",
  ".venv",
  "__pycache__",
  ".next",
  "target",
]);

export const readTool = defineTool({
  name: "read",
  description:
    "Read a text file. Returns numbered lines `N:text` and a header `[path#TAG]`; use the TAG for hashline edits. Use offset/limit for large files.",
  args: z.object({
    path: z.string(),
    offset: z.number().int().min(1).optional().describe("1-based first line"),
    limit: z.number().int().min(1).max(MAX_LINES).optional(),
  }),
  mutates: false,
  async run(a, ctx) {
    const abs = resolveIn(ctx.root, a.path);
    if (!existsSync(abs)) throw new ToolError(`no such file: ${a.path}`);
    if (statSync(abs).isDirectory()) throw new ToolError(`${a.path} is a directory; use list`);
    const text = readFileSync(abs, "utf8");
    const tag = fileTag(text);
    ctx.seenTags?.set(abs, tag);
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    if (text.endsWith("\n")) lines.pop();
    const start = (a.offset ?? 1) - 1;
    const end = Math.min(lines.length, start + (a.limit ?? MAX_LINES));
    let body = numbered(lines.slice(start, end), start + 1);
    if (body.length > MAX_BYTES) body = `${body.slice(0, MAX_BYTES)}\n… (truncated; use offset/limit)`;
    const more = end < lines.length ? `\n… ${lines.length - end} more lines (offset=${end + 1})` : "";
    return {
      content: `[${rel(ctx.root, abs)}#${tag}] ${lines.length} lines\n${body}${more}`,
      details: { path: rel(ctx.root, abs) },
    };
  },
});

export const listTool = defineTool({
  name: "list",
  description: "List a directory (one level). Directories end with /.",
  args: z.object({ path: z.string().default(".") }),
  mutates: false,
  async run(a, ctx) {
    const abs = resolveIn(ctx.root, a.path);
    if (!existsSync(abs)) throw new ToolError(`no such directory: ${a.path}`);
    const entries = readdirSync(abs, { withFileTypes: true })
      .filter((e) => !IGNORED.has(e.name))
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort();
    return { content: entries.join("\n") || "(empty)" };
  },
});

export const globTool = defineTool({
  name: "glob",
  description: "Find files by glob pattern (e.g. `src/**/*.ts`). Ignores node_modules, .git, build output.",
  args: z.object({ pattern: z.string(), limit: z.number().int().min(1).max(2000).default(300) }),
  mutates: false,
  async run(a, ctx) {
    const out: string[] = [];
    for (const f of new Bun.Glob(a.pattern).scanSync({ cwd: ctx.root, onlyFiles: true, dot: false })) {
      const norm = f.replace(/\\/g, "/");
      if (norm.split("/").some((seg) => IGNORED.has(seg))) continue;
      out.push(norm);
      if (out.length >= a.limit) break;
    }
    return { content: out.sort().join("\n") || "(no matches)" };
  },
});

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

export const grepTool = defineTool({
  name: "grep",
  description:
    "Search file contents with a regular expression. Prefer graph_query for symbols; grep is for strings, error messages and config keys.",
  args: z.object({
    pattern: z.string(),
    path: z.string().default("."),
    glob: z.string().optional(),
    ignoreCase: z.boolean().default(false),
    limit: z.number().int().min(1).max(1000).default(100),
  }),
  mutates: false,
  async run(a, ctx) {
    const base = resolveIn(ctx.root, a.path);
    let re: RegExp;
    try {
      re = new RegExp(a.pattern, a.ignoreCase ? "i" : "");
    } catch (e) {
      throw new ToolError(`invalid regex: ${String(e)}`);
    }
    const g = a.glob ? new Bun.Glob(a.glob) : null;
    const hits: string[] = [];
    const files = statSync(base).isDirectory() ? walk(base) : [base];
    for (const f of files) {
      const r = rel(ctx.root, f);
      if (g && !g.match(r)) continue;
      let text: string;
      try {
        if (statSync(f).size > 2 * 1024 * 1024) continue;
        text = readFileSync(f, "utf8");
      } catch {
        continue;
      }
      if (text.includes("\u0000")) continue;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i]!)) {
          hits.push(`${r}:${i + 1}:${lines[i]!.slice(0, 300)}`);
          if (hits.length >= a.limit)
            return { content: `${hits.join("\n")}\n… (limit reached)${leaseHint(ctx, hits)}` };
        }
      }
    }
    return { content: (hits.join("\n") || "(no matches)") + leaseHint(ctx, hits) };
  },
});

/**
 * TA §9.3: grep that lands outside the task's leased paths returns a hint to query the graph first, so agents
 * reach for symbols and owners instead of reading code they may not edit.
 */
function leaseHint(ctx: ToolContext, hits: string[]): string {
  const check = ctx.checkWrite;
  if (!check || !hits.length) return "";
  const files = [...new Set(hits.map((h) => h.slice(0, h.indexOf(":"))))];
  const outside = files.filter((f) => check(join(ctx.root, f)));
  if (!outside.length) return "";
  const shown = outside.slice(0, 3).join(", ") + (outside.length > 3 ? ", …" : "");
  return `\n\nNote: ${outside.length} matching file(s) are outside your allowed paths (${shown}). Query the graph first (graph_query / graph_neighbors) to find the symbol and its owner; do not edit those files.`;
}

export const writeTool = defineTool({
  name: "write",
  description: "Create a new file (or fully replace one you have read). Parent directories are created.",
  args: z.object({ path: z.string(), content: z.string() }),
  mutates: true,
  async run(a, ctx) {
    const abs = resolveIn(ctx.root, a.path);
    guardWrite(ctx, abs);
    const before = existsSync(abs) ? readFileSync(abs, "utf8") : "";
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, a.content);
    const r = rel(ctx.root, abs);
    const d = unifiedDiff(r, before, a.content);
    ctx.seenTags?.set(abs, fileTag(a.content));
    return {
      content: `${before ? "overwrote" : "created"} ${r} (+${d.added} −${d.removed})`,
      details: { path: r, unifiedDiff: d.diff, added: d.added, removed: d.removed },
    };
  },
});
