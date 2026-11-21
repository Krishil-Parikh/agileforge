// `edit` strategy "replace": exact old→new text replacement, unique match required, fuzzy fallback.
// Adapted from earendil-works/pi@780bf31fca:packages/coding-agent/src/core/tools/edit-diff.ts
// (fuzzyFindText / normalizeForFuzzyMatch / error wording) — typebox→zod, single-file, no mutation queue.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { unifiedDiff } from "../diff.ts";
import { guardWrite } from "../guard.ts";
import { rel, resolveIn } from "../paths.ts";
import { defineTool, ToolError } from "../types.ts";
import { fileTag } from "./hashline.ts";

export function normalizeForFuzzyMatch(text: string): string {
  return text
    .normalize("NFKC")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐‑‒–—―−]/g, "-")
    .replace(/[  -   　]/g, " ");
}

export interface Edit {
  oldText: string;
  newText: string;
}

/** Applies edits to LF content. Throws ToolError with pi's messages on missing/duplicate matches.
 *  Exact matching first; if any edit only matches after normalisation, the whole operation runs in
 *  normalised space (as pi does). */
export function applyEdits(path: string, content: string, edits: Edit[]): { result: string; fuzzy: boolean } {
  const exact = edits.every((e) => e.oldText && content.includes(e.oldText));
  const base = exact ? content : normalizeForFuzzyMatch(content);
  const located: Array<{ index: number; length: number; newText: string }> = [];
  for (const [i, e] of edits.entries()) {
    const label = edits.length === 1 ? "the text" : `edits[${i}]`;
    if (!e.oldText) throw new ToolError(`oldText must not be empty in ${path}.`);
    const needle = exact ? e.oldText : normalizeForFuzzyMatch(e.oldText);
    const idx = base.indexOf(needle);
    if (idx === -1)
      throw new ToolError(
        `Could not find ${label} in ${path}. The old text must match exactly including all whitespace and newlines.`,
      );
    const occurrences = base.split(needle).length - 1;
    if (occurrences > 1)
      throw new ToolError(
        `Found ${occurrences} occurrences of ${label} in ${path}. The text must be unique. Please provide more context to make it unique.`,
      );
    located.push({ index: idx, length: needle.length, newText: e.newText });
  }
  located.sort((a, b) => a.index - b.index);
  for (let i = 1; i < located.length; i++) {
    if (located[i]!.index < located[i - 1]!.index + located[i - 1]!.length)
      throw new ToolError(`edits overlap in ${path}`);
  }
  let out = base;
  for (const l of [...located].reverse()) out = out.slice(0, l.index) + l.newText + out.slice(l.index + l.length);
  if (out === content) throw new ToolError(`No changes made to ${path}. The replacement produced identical content.`);
  return { result: out, fuzzy: !exact };
}

export const editTool = defineTool({
  name: "edit",
  description:
    "Edit a file by replacing exact text. Each oldText must appear exactly once; include enough surrounding lines to make it unique. Several non-overlapping edits may be given.",
  args: z.object({
    path: z.string(),
    edits: z.array(z.object({ oldText: z.string(), newText: z.string() })).min(1),
  }),
  mutates: true,
  async run(a, ctx) {
    const abs = resolveIn(ctx.root, a.path);
    if (!existsSync(abs)) throw new ToolError(`no such file: ${a.path} (use write to create it)`);
    guardWrite(ctx, abs);
    const raw = readFileSync(abs, "utf8");
    const crlf = raw.includes("\r\n");
    const before = raw.replace(/\r\n/g, "\n");
    const r = rel(ctx.root, abs);
    const { result, fuzzy } = applyEdits(r, before, a.edits);
    writeFileSync(abs, crlf ? result.replace(/\n/g, "\r\n") : result);
    ctx.seenTags?.set(abs, fileTag(result));
    const d = unifiedDiff(r, before, result);
    return {
      content: `edited ${r} (+${d.added} −${d.removed})${fuzzy ? " [fuzzy whitespace/quote match]" : ""}`,
      details: { path: r, unifiedDiff: d.diff, added: d.added, removed: d.removed },
    };
  },
});
