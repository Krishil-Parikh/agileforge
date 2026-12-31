// Section/REQ helpers for generated documents (plan P8-13; TA §15.2 required sections). Pure parsing, no I/O.
export type DocKind = "PRD" | "TA" | "DESIGN";

/** Required `##` section headings, in order, per doc kind (TA §15.2 / prompts/ceremonies/doc-*.md). */
export const REQUIRED_SECTIONS: Record<DocKind, string[]> = {
  PRD: ["Problem", "Users", "Goals", "Requirements", "Non-goals", "Success metrics"],
  TA: [
    "Architecture",
    "Components",
    "Database schema",
    "APIs",
    "Data flows",
    "Infrastructure",
    "Risks",
    "Requirement mapping",
  ],
  DESIGN: ["ER diagram", "Flows", "Sequences", "Screens", "Requirement mapping"],
};

/**
 * The document itself, without wrappers small models add (live run, qwen2.5-coder:7b): the whole doc inside one
 * ```markdown fence, a preamble echoed from the prompt ("## Current DESIGN.md"), chatter after the closing fence.
 * The nested fences also hid a broken mermaid block from the diagram check.
 */
export function unwrapDoc(md: string): string {
  let s = md.trim();
  const lines = s.split("\n");
  const open = lines.findIndex((l, k) => k < 4 && /^```(?:markdown|md)\s*$/i.test(l.trim()));
  if (open >= 0) {
    let close = lines.length - 1;
    while (close > open && lines[close]!.trim() !== "```") close--;
    const inner = lines.slice(open + 1, close);
    const fences = inner.filter((l) => /^\s*```/.test(l)).length;
    // Balanced inner fences: `close` is the outer fence. Otherwise the outer fence was never closed.
    s = (close > open && fences % 2 === 0 ? inner : lines.slice(open + 1)).join("\n").trim();
  }
  // "```mermaid flowchart TD" on one line (live run): the diagram type belongs on the next line.
  s = s.replace(/^(\s*)```mermaid[ \t]+(\S.*)$/gm, "$1```mermaid\n$1$2");
  s = plainHeadings(liftHeadings(s));
  const h1 = s.search(/^# /m);
  if (h1 > 0 && h1 < 400) s = s.slice(h1);
  return s.trim();
}

/** `## Title` / `### Section` / `#### REQ-001` (live run, qwen2.5-coder:7b) → `#` / `##` / `###`. Code fences kept. */
function liftHeadings(md: string): string {
  const lines = md.split("\n");
  let fence = false;
  const levels: number[] = lines.map((l) => {
    if (/^\s*```/.test(l)) fence = !fence;
    const m = !fence && /^(#{1,6}) /.exec(l);
    return m ? m[1]!.length : 0;
  });
  const hs = levels.filter((n) => n > 0);
  const min = Math.min(7, ...hs);
  // Only a title written too deep: one heading at the top level, first, everything else below it. A doc with
  // correct `##` sections and no title is left alone.
  if (min <= 1 || min === 7 || hs[0] !== min || hs.filter((n) => n === min).length !== 1) return md;
  const isHeading = levels.map((n) => n > 0);
  const shift = min - 1;
  return lines.map((l, i) => (isHeading[i] ? l.slice(shift) : l)).join("\n");
}

const SECTION_NAMES = new Map(
  Object.values(REQUIRED_SECTIONS)
    .flat()
    .map((n) => [n.toLowerCase(), n]),
);

/**
 * `## 1. Problem`, `## **Problem**`, `## Problem:` → `## Problem`; `### 4.1 REQ-001: Title` → `### REQ-001: Title`.
 * The prompts list the sections as a numbered list, so models number the headings too. Live run: every first draft
 * was refused for it and written a second time, minutes per document. Other headings and code fences are kept.
 */
function plainHeadings(md: string): string {
  let fence = false;
  return md
    .split("\n")
    .map((l) => {
      if (/^\s*```/.test(l)) fence = !fence;
      const m = fence ? null : /^(#{2,3}) [\s*]*(?:\d+(?:\.\d+)*[.):]?\s+)?(.*?)[\s*]*$/.exec(l);
      if (!m) return l;
      const text = m[2]!.replace(/^\*+/, "");
      if (m[1] === "###") return /^REQ-\d+/i.test(text) ? `### ${text}` : l;
      const name = SECTION_NAMES.get(text.replace(/[\s*:]+$/, "").toLowerCase());
      return name ? `## ${name}` : l;
    })
    .join("\n");
}

/**
 * All required sections present but out of order (live run: DESIGN put "Requirement mapping" before "Screens")
 * → move whole `##` blocks into the required order. Extra sections travel with the block before them. Nothing is
 * rewritten, so this is safe to do instead of spending a model retry.
 */
export function reorderSections(kind: DocKind, md: string): string {
  const req = REQUIRED_SECTIONS[kind].map((x) => x.toLowerCase());
  const lines = md.split("\n");
  const blocks: { head: string | null; lines: string[] }[] = [{ head: null, lines: [] }];
  let fence = false;
  for (const l of lines) {
    if (/^\s*```/.test(l)) fence = !fence;
    if (!fence && l.startsWith("## ")) blocks.push({ head: l.slice(3).trim().toLowerCase(), lines: [l] });
    else blocks.at(-1)!.lines.push(l);
  }
  const heads = blocks.map((x) => x.head);
  if (!req.every((r) => heads.includes(r))) return md;
  const seen = new Set<string>();
  let key = -1;
  const keyed = blocks.map((x, i) => {
    if (i === 0) return { x, key: -1, i };
    const k = x.head && !seen.has(x.head) ? req.indexOf(x.head) : -1;
    if (x.head) seen.add(x.head);
    if (k >= 0) key = k;
    return { x, key, i };
  });
  keyed.sort((a, b) => a.key - b.key || a.i - b.i);
  return keyed.flatMap((k) => k.x.lines).join("\n");
}

/** Every `## ` heading in the document, in order, trimmed. */
export function headings(md: string): string[] {
  return md
    .split("\n")
    .filter((l) => l.startsWith("## "))
    .map((l) => l.slice(3).trim());
}

/** Missing or out-of-order required sections for a doc kind. Order follows the first occurrence of each. */
export function checkSections(kind: DocKind, md: string): string[] {
  const req = REQUIRED_SECTIONS[kind];
  const seen = headings(md);
  const problems: string[] = [];
  const idxs: number[] = [];
  for (const s of req) {
    const i = seen.findIndex((h) => h.toLowerCase() === s.toLowerCase());
    if (i < 0) problems.push(`missing section: ${s}`);
    else idxs.push(i);
  }
  for (let i = 1; i < idxs.length; i++) if (idxs[i]! <= idxs[i - 1]!) problems.push(`out of order: ${req[i]}`);
  // Every requirement needs testable acceptance criteria: the verifier judges MET against them (live run: a 7B
  // model wrote four REQs with descriptions only).
  if (kind === "PRD")
    for (const r of extractRequirements(md))
      if (!r.criteria.length || !/acceptance criteria/i.test(md.split(`### ${r.id}`)[1]?.split("\n### ")[0] ?? ""))
        problems.push(`${r.id} has no "Acceptance criteria:" bullet list`);
  return problems;
}

/** `REQ-001` style ids, in first-appearance order, deduped. Accepts any digit width. */
export function extractReqIds(md: string): string[] {
  return [...new Set([...md.matchAll(/\bREQ-(\d+)\b/g)].map((m) => `REQ-${m[1]!.padStart(3, "0")}`))];
}

/** `### REQ-001: Title` blocks in the Requirements section: id → { title, description, criteria }. */
export function extractRequirements(
  md: string,
): { id: string; title: string; description: string; criteria: string[] }[] {
  const out: { id: string; title: string; description: string; criteria: string[] }[] = [];
  const blocks = md.split(/\n(?=### )/);
  for (const b of blocks) {
    const m = /^### (REQ-\d+)[:\s]+(.*)/i.exec(b);
    if (!m) continue;
    const body = b.slice(m[0].length);
    const criteria = body.split("\n").filter((l) => /^\s*[-*]\s+/.test(l) && !/^\s*[-*]\s*(REQ|Acceptance)/i.test(l));
    const desc = body
      .split(/\n\s*Acceptance criteria/i)[0]!
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !/^[-*]/.test(l))
      .join(" ")
      .trim();
    out.push({ id: m[1]!.toUpperCase(), title: m[2]!.trim(), description: desc, criteria });
  }
  return out;
}

/** CREATE TABLE names in a DDL block (used by ER ↔ DDL consistency, P8-15). */
export function extractTables(ddl: string): string[] {
  return [...ddl.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([A-Za-z0-9_.-]+)/gi)].map((m) =>
    m[1]!.toLowerCase(),
  );
}

/** OpenAPI `paths:` endpoint keys from a yaml block (used by API ↔ TA consistency, P8-15). */
export function extractEndpoints(yaml: string): string[] {
  const out: string[] = [];
  let inPaths = false;
  for (const line of yaml.split("\n")) {
    if (/^\s*paths:\s*$/.test(line)) {
      inPaths = true;
      continue;
    }
    if (inPaths) {
      if (line.trim() && !/^\s/.test(line)) break;
      const m = /^\s{2}(\/[^:\s]+):/.exec(line);
      if (m) out.push(m[1]!);
    }
  }
  return out;
}
