// `edit` strategy "hashline": edit by line numbers anchored to a 4-hex snapshot TAG; stale tags are rejected,
// so an agent can never overwrite a file that changed under it (TA §8.3).
// Ported from can1357/oh-my-pi@2843591798 (Rust): crates/edit/src/store.rs `file_hash` (xxh32 over content with
// trailing whitespace stripped per line, & 0xffff, 4 uppercase hex) and the core op set of
// crates/edit/prompts/hashline.md: `PUT N.=M:`, `PUT <N:`, `PUT >N:` (`<1`, `>$`), `CUT N.=M`.
// Not ported (v1): block `*` locators, registers, REM/MV — see vendor/oh-my-pi for the full grammar.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { unifiedDiff } from "../diff.ts";
import { guardWrite } from "../guard.ts";
import { rel, resolveIn } from "../paths.ts";
import { defineTool, ToolError } from "../types.ts";

export function fileTag(text: string): string {
  const normalized = text
    .split("\n")
    .map((l) => l.replace(/[ \t\r]+$/, ""))
    .join("\n");
  const h = Bun.hash.xxHash32(normalized, 0) & 0xffff;
  return h.toString(16).toUpperCase().padStart(4, "0");
}

export const numbered = (lines: string[], start = 1) => lines.map((l, i) => `${start + i}:${l}`).join("\n");

type Op =
  | { kind: "put_range"; start: number; end: number; body: string[] }
  | { kind: "insert"; where: "before" | "after"; line: number | "eof"; body: string[] }
  | { kind: "cut"; start: number; end: number };

export interface HashlinePatch {
  path: string;
  tag: string;
  ops: Op[];
}

const HEADER = /^\[(.+)#([0-9A-F]{4})\]$/;
const PUT_RANGE = /^PUT ([1-9]\d*)\.=([1-9]\d*):$/;
const PUT_GAP = /^PUT ([<>])([1-9]\d*|\$):$/;
const CUT = /^CUT ([1-9]\d*)\.=([1-9]\d*)$/;

export function parseHashline(text: string): HashlinePatch[] {
  const patches: HashlinePatch[] = [];
  let cur: HashlinePatch | null = null;
  let body: string[] | null = null;
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw;
    const h = HEADER.exec(line.trim());
    if (h) {
      cur = { path: h[1]!, tag: h[2]!, ops: [] };
      patches.push(cur);
      body = null;
      continue;
    }
    if (!cur) {
      if (line.trim()) throw new ToolError(`hashline: expected a [path#TAG] header before "${line}"`);
      continue;
    }
    let m = PUT_RANGE.exec(line.trim());
    if (m) {
      const start = Number(m[1]);
      const end = Number(m[2]);
      if (end < start) throw new ToolError(`hashline: range ${start}.=${end} is reversed`);
      body = [];
      cur.ops.push({ kind: "put_range", start, end, body });
      continue;
    }
    m = PUT_GAP.exec(line.trim());
    if (m) {
      body = [];
      cur.ops.push({
        kind: "insert",
        where: m[1] === "<" ? "before" : "after",
        line: m[2] === "$" ? "eof" : Number(m[2]),
        body,
      });
      continue;
    }
    m = CUT.exec(line.trim());
    if (m) {
      cur.ops.push({ kind: "cut", start: Number(m[1]), end: Number(m[2]) });
      body = null;
      continue;
    }
    if (line.startsWith("+") && body) {
      body.push(line.slice(1));
      continue;
    }
    if (!line.trim()) continue;
    throw new ToolError(`hashline: unrecognised line "${line}" (body rows start with +)`);
  }
  return patches;
}

/** Applies ops against original line numbers (never hunk-shifted), bottom-up. */
export function applyHashline(lines: string[], ops: Op[]): string[] {
  const n = lines.length;
  const check = (l: number) => {
    if (l < 1 || l > Math.max(1, n)) throw new ToolError(`hashline: line ${l} is out of range (file has ${n} lines)`);
  };
  const spans = ops.map((op) => {
    if (op.kind === "insert") {
      const at =
        op.line === "eof" ? n : op.where === "before" ? (check(op.line), op.line - 1) : (check(op.line), op.line);
      return { from: at, to: at, body: op.body, order: op.where === "before" ? 0 : 1 };
    }
    check(op.start);
    check(op.end);
    return { from: op.start - 1, to: op.end, body: op.kind === "cut" ? [] : op.body, order: 2 };
  });
  const sorted = [...spans].sort((a, b) => a.from - b.from || a.order - b.order);
  for (let i = 1; i < sorted.length; i++) {
    const p = sorted[i - 1]!;
    const c = sorted[i]!;
    if (c.from < p.to) throw new ToolError("hashline: operations overlap; split them or use one range");
  }
  let out = [...lines];
  for (const s of [...sorted].reverse()) out = [...out.slice(0, s.from), ...s.body, ...out.slice(s.to)];
  return out;
}

export const hashlineTool = defineTool({
  name: "edit",
  description:
    "Edit files by line number. Input: `[path#TAG]` header (TAG from your latest read), then ops: `PUT N.=M:` replace lines N–M with `+` rows; `PUT <N:`/`PUT >N:` insert before/after line N (`>$` = end); `CUT N.=M` delete. Body rows start with `+`. Line numbers refer to the file as last read. A stale TAG is rejected: re-read and retry.",
  args: z.object({ patch: z.string() }),
  mutates: true,
  async run(a, ctx) {
    const patches = parseHashline(a.patch);
    if (!patches.length) throw new ToolError("hashline: no [path#TAG] section found");
    const summaries: string[] = [];
    const diffs: string[] = [];
    let added = 0;
    let removed = 0;
    // Validate every tag before writing anything (all-or-nothing).
    const prepared = patches.map((p) => {
      const abs = resolveIn(ctx.root, p.path);
      if (!existsSync(abs)) throw new ToolError(`no such file: ${p.path} (use write to create it)`);
      guardWrite(ctx, abs);
      const raw = readFileSync(abs, "utf8");
      const text = raw.replace(/\r\n/g, "\n");
      const actual = fileTag(text);
      if (actual !== p.tag)
        throw new ToolError(
          `stale tag for ${p.path}: you used #${p.tag} but the file is now #${actual}. Re-read the file and retry.`,
        );
      return { p, abs, raw, text };
    });
    for (const { p, abs, raw, text } of prepared) {
      const trailing = text.endsWith("\n");
      const lines = text.split("\n");
      if (trailing) lines.pop();
      const next = applyHashline(lines, p.ops).join("\n") + (trailing ? "\n" : "");
      writeFileSync(abs, raw.includes("\r\n") ? next.replace(/\n/g, "\r\n") : next);
      const r = rel(ctx.root, abs);
      const d = unifiedDiff(r, text, next);
      const tag = fileTag(next);
      ctx.seenTags?.set(abs, tag);
      added += d.added;
      removed += d.removed;
      diffs.push(d.diff);
      summaries.push(`[${r}#${tag}] +${d.added} −${d.removed}`);
    }
    return {
      content: `edited ${summaries.join(", ")} — line numbers changed; use the new tags`,
      details: { path: patches.map((p) => p.path).join(", "), unifiedDiff: diffs.join("\n"), added, removed },
    };
  },
});
