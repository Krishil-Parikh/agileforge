// Cross-document consistency (plan P8-15; TA §15.2): every PRD REQ appears in TA and DESIGN, ER entities ↔
// DDL tables, DESIGN APIs ↔ TA OpenAPI paths. `fixConsistency` runs the doc-consistency author loop per round
// (≤2), adopting a rewritten doc only when its required sections survive. Pure text; the host injects render+write.
import type { DocAuthor, DocSet } from "./generate.ts";
import { extractMermaid } from "./mermaid.ts";
import { checkSections, type DocKind, extractEndpoints, extractReqIds, extractTables, unwrapDoc } from "./sections.ts";

export interface ConsistencyFinding {
  check: "req-coverage" | "er-ddl" | "api-ta";
  /** Document the fix belongs to (doc-consistency rewrites one doc at a time). */
  doc: DocKind;
  detail: string;
}

const DOC_NAME: Record<DocKind, string> = { PRD: "PRD.md", TA: "TECHNICAL_APPROACH.md", DESIGN: "DESIGN.md" };
const byKind: Record<DocKind, keyof DocSet> = { PRD: "prd", TA: "ta", DESIGN: "design" };
const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** `/orders/{id}/cancel` (TA template) matches `/orders/12/cancel` (DESIGN usage) segment-wise. */
function pathMatches(template: string, actual: string): boolean {
  const t = template.split("/").filter(Boolean);
  const a = actual.split("/").filter(Boolean);
  if (t.length !== a.length) return false;
  return t.every((seg, i) => /^\{.*\}$/.test(seg) || seg === a[i]);
}

/** Entities referenced in erDiagram blocks (relationship sides and `{`-block headers). */
export function extractErEntities(erMd: string): string[] {
  const out = new Set<string>();
  const rel = /^\s*([A-Za-z_][\w-]*)\s+[|}{o.]+-{2,3}[|}{o.]+\s+([A-Za-z_][\w-]*)\s*:/;
  for (const b of extractMermaid(erMd)) {
    if (b.type !== "erDiagram") continue;
    for (const raw of b.code.split("\n")) {
      const l = raw.trim();
      const m = rel.exec(l);
      if (m) {
        out.add(m[1]!);
        out.add(m[2]!);
        continue;
      }
      const block = /^([A-Za-z_][\w-]*)\s*\{/.exec(l);
      if (block) out.add(block[1]!);
    }
  }
  return [...out];
}

/** `METHOD /path` pairs mentioned anywhere in a doc (sequence labels, screens, prose). */
export function extractApiRefs(md: string): { method: string; path: string }[] {
  return [...md.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[^\s`"'<>,;)]+)/gi)].map((m) => ({
    method: m[1]!.toUpperCase(),
    path: m[2]!,
  }));
}

export function checkConsistency(docs: DocSet): ConsistencyFinding[] {
  const out: ConsistencyFinding[] = [];
  const reqs = extractReqIds(docs.prd);
  for (const kind of ["TA", "DESIGN"] as DocKind[]) {
    const have = new Set(extractReqIds(docs[byKind[kind]]));
    for (const r of reqs)
      if (!have.has(r)) out.push({ check: "req-coverage", doc: kind, detail: `${r} missing from ${DOC_NAME[kind]}` });
  }
  const tables = extractTables(docs.ta);
  const tableSet = new Set(tables.map(norm));
  const entities = extractErEntities(docs.design);
  const entitySet = new Set(entities.map(norm));
  for (const t of tables)
    if (!entitySet.has(norm(t)))
      out.push({ check: "er-ddl", doc: "DESIGN", detail: `DDL table "${t}" has no entity in the ER diagram` });
  for (const e of entities)
    if (!tableSet.has(norm(e)))
      out.push({ check: "er-ddl", doc: "TA", detail: `ER entity "${e}" has no CREATE TABLE in the DDL` });
  const taPaths = extractEndpoints(docs.ta);
  for (const ref of extractApiRefs(docs.design)) {
    if (!taPaths.some((tp) => pathMatches(tp, ref.path)))
      out.push({
        check: "api-ta",
        doc: "TA",
        detail: `${ref.method} ${ref.path} used in DESIGN but not defined in the TA OpenAPI paths`,
      });
  }
  return out;
}

export interface ConsistencyFixResult {
  docs: DocSet;
  rounds: number;
  remaining: ConsistencyFinding[];
}

/** One round = one doc-consistency call per affected doc; the rewrite is kept only if sections still validate. */
export async function fixConsistency(
  docs: DocSet,
  author: DocAuthor,
  o: { maxRounds?: number } = {},
): Promise<ConsistencyFixResult> {
  const maxRounds = o.maxRounds ?? 2;
  const working = { ...docs };
  let findings = checkConsistency(working);
  let rounds = 0;
  while (findings.length && rounds < maxRounds) {
    rounds++;
    for (const kind of ["TA", "DESIGN"] as DocKind[]) {
      const mine = findings.filter((f) => f.doc === kind);
      if (!mine.length) continue;
      const others = (["PRD", "TA", "DESIGN"] as DocKind[])
        .filter((k) => k !== kind)
        .map((k) => `## ${DOC_NAME[k]}\n${working[byKind[k]]}`)
        .join("\n\n");
      const prompt = author.render("doc-consistency", {
        findings: mine.map((f) => `- [${f.check}] ${f.detail}`).join("\n"),
        doc: DOC_NAME[kind],
        content: working[byKind[kind]],
        others,
      });
      // The prompt shows the other docs under "## Other documents (read-only)"; small models echo them back.
      const rewritten = unwrapDoc(await author.write(prompt, `doc-consistency:${kind}`))
        .split(/\n## Other documents\b/i)[0]!
        .trim();
      if (!rewritten || checkSections(kind, rewritten).length) continue;
      working[byKind[kind]] = rewritten;
    }
    findings = checkConsistency(working);
  }
  return { docs: working, rounds, remaining: findings };
}
