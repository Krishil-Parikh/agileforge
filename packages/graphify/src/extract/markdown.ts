// Port of graphify/extractors/markdown.py (structural part): a page node per file, a node per heading
// (contains hierarchy by level, fences and frontmatter skipped), and `references` edges for relative links and
// [[wikilinks]] to other corpus documents. Inline `code` spans that name a code symbol become INFERRED
// `mentions` edges after resolution (Graphify's semantic pass does this with an LLM; here it is lexical).
import { readFileSync } from "node:fs";
import { basename, join, posix } from "node:path";
import type { GEdge, GNode } from "../graph.ts";
import { fileStem, makeId } from "../ids.ts";

export interface DocExtraction {
  file: string;
  fileId: string;
  nodes: GNode[];
  edges: GEdge[];
  links: Array<{ from: string; target: string; line: number }>;
  mentions: Array<{ from: string; symbol: string; line: number }>;
  words: number;
}

export function extractMarkdown(root: string, file: string): DocExtraction {
  const text = readFileSync(join(root, file), "utf8");
  const stem = fileStem(file);
  const fileId = makeId(stem);
  const nodes: GNode[] = [
    {
      id: fileId,
      label: basename(file),
      file_type: "document",
      source_file: file,
      source_location: "L1",
      type: "file",
    },
  ];
  const edges: GEdge[] = [];
  const links: DocExtraction["links"] = [];
  const mentions: DocExtraction["mentions"] = [];
  const stack: Array<{ level: number; id: string }> = [];
  const seen = new Set([fileId]);
  let inFence = false;
  let inFront = false;
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const ln = i + 1;
    if (i === 0 && line.trim() === "---") {
      inFront = true;
      return;
    }
    if (inFront) {
      if (line.trim() === "---") inFront = false;
      return;
    }
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    const owner = stack.at(-1)?.id ?? fileId;
    if (h) {
      const level = h[1]!.length;
      while (stack.length && stack.at(-1)!.level >= level) stack.pop();
      const parent = stack.at(-1)?.id ?? fileId;
      let id = makeId(stem, h[2]!);
      if (seen.has(id)) id = makeId(stem, h[2]!, String(ln));
      seen.add(id);
      nodes.push({
        id,
        label: h[2]!.replace(/[`*_]/g, ""),
        file_type: "document",
        source_file: file,
        source_location: `L${ln}`,
        type: "heading",
      });
      edges.push({
        source: parent,
        target: id,
        relation: "contains",
        confidence: "EXTRACTED",
        source_file: file,
        source_location: `L${ln}`,
        weight: 1,
      });
      stack.push({ level, id });
      return;
    }
    for (const m of line.matchAll(/\[[^\]]*\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
      const t = m[1]!;
      if (!/^[a-z]+:/i.test(t))
        links.push({ from: owner, target: posix.normalize(posix.join(posix.dirname(file), decodeURI(t))), line: ln });
    }
    for (const m of line.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g))
      links.push({ from: owner, target: `[[${m[1]!.trim()}]]`, line: ln });
    for (const m of line.matchAll(/`([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(?:\(\))?`/g)) {
      const sym = m[1]!.split(".").pop()!;
      if (sym.length > 2) mentions.push({ from: owner, symbol: sym, line: ln });
    }
  });
  return { file, fileId, nodes, edges, links, mentions, words: text.split(/\s+/).filter(Boolean).length };
}
