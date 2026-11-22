// Port of graphify/report.py `generate()`: GRAPH_REPORT.md with the same sections and wording — Corpus Check,
// Summary (confidence mix), Graph Freshness, Community Hubs, God Nodes, Surprising Connections, Import Cycles,
// Hyperedges, Communities (cohesion + members, thin ones omitted), Ambiguous Edges, Knowledge Gaps, and Suggested
// Questions.
import {
  findImportCycles,
  type GodNode,
  isConceptNode,
  isContainsOnlyAstNode,
  isFileNode,
  type Question,
  type Surprise,
} from "./analyze.ts";
import type { Detection } from "./detect.ts";
import type { Graph } from "./graph.ts";

export interface ReportInput {
  G: Graph;
  communities: Map<number, string[]>;
  cohesion: Map<number, number>;
  labels: Map<number, string>;
  gods: GodNode[];
  surprises: Surprise[];
  detection: Detection;
  tokenCost?: { input: number; output: number };
  root: string;
  questions?: Question[];
  minCommunitySize?: number;
  builtAtCommit?: string | null;
}

export function generate(r: ReportInput): string {
  const { G } = r;
  const min = r.minCommunitySize ?? 3;
  const today = new Date().toISOString().slice(0, 10);
  const conf = [...G.edges()].map((e) => e.confidence);
  const total = conf.length || 1;
  const pct = (c: string) => Math.round((conf.filter((x) => x === c).length / total) * 100);
  const inf = [...G.edges()].filter((e) => e.confidence === "INFERRED");
  const infAvg = inf.length
    ? Math.round((inf.reduce((s, e) => s + (e.confidence_score ?? 0.5), 0) / inf.length) * 100) / 100
    : null;
  const rootLabel = r.root.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? r.root;
  const real = (n: string) => !isFileNode(G, n) && !isConceptNode(G, n) && G.nodes.get(n)?.file_type !== "rationale";
  const realCount = (ns: string[]) => ns.filter(real).length;
  const L: string[] = [`# Graph Report - ${rootLabel}  (${today})`, "", "## Corpus Check"];
  if (r.detection.warning) L.push(`- ${r.detection.warning}`);
  else {
    L.push(
      `- ${r.detection.total_files} files · ~${r.detection.total_words.toLocaleString("en-US")} words`,
      "- Verdict: corpus is large enough that graph structure adds value.",
    );
    if (r.detection.unclassified.length) {
      const counts = new Map<string, number>();
      for (const p of r.detection.unclassified) {
        const e = p.includes(".") ? p.slice(p.lastIndexOf(".")) : "(none)";
        counts.set(e, (counts.get(e) ?? 0) + 1);
      }
      const top = [...counts]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([e, n]) => `${e} ${n}`)
        .join(", ");
      L.push(`- Unclassified: ${r.detection.unclassified.length} file(s) not represented in the graph (top: ${top})`);
    }
  }
  const thin = [...r.communities.values()].filter((ns) => realCount(ns) < min).length;
  const shown = [...r.communities.values()].filter((ns) => realCount(ns) >= min).length;
  L.push(
    "",
    "## Summary",
    `- ${G.nodeCount} nodes · ${G.edgeCount} edges · ${r.communities.size} communities${thin ? ` (${shown} shown, ${thin} thin omitted)` : ""}`,
    `- Extraction: ${pct("EXTRACTED")}% EXTRACTED · ${pct("INFERRED")}% INFERRED · ${pct("AMBIGUOUS")}% AMBIGUOUS${infAvg !== null ? ` · INFERRED: ${inf.length} edges (avg confidence: ${infAvg})` : ""}`,
    `- Token cost: ${(r.tokenCost?.input ?? 0).toLocaleString("en-US")} input · ${(r.tokenCost?.output ?? 0).toLocaleString("en-US")} output`,
  );
  if (r.builtAtCommit)
    L.push(
      "",
      "## Graph Freshness",
      `- Built from commit: \`${r.builtAtCommit.slice(0, 8)}\``,
      "- Run `git rev-parse HEAD` and compare to check if the graph is stale.",
      "- AgileForge refreshes the graph after every merge into `integrated` (no API cost).",
    );
  const nonEmpty = [...r.communities].filter(([, ns]) => ns.some(real));
  if (nonEmpty.length) {
    L.push("", "## Community Hubs (Navigation)");
    for (const [cid] of nonEmpty) L.push(`- ${r.labels.get(cid) ?? `Community ${cid}`}`);
  }
  L.push("", "## God Nodes (most connected - your core abstractions)");
  for (const [i, g] of r.gods.entries()) L.push(`${i + 1}. \`${g.label}\` - ${g.degree} edges`);
  L.push("", "## Surprising Connections (you probably didn't know these)");
  if (r.surprises.length)
    for (const s of r.surprises) {
      const tag =
        s.confidence === "INFERRED" && s.confidence_score !== undefined
          ? `INFERRED ${s.confidence_score.toFixed(2)}`
          : s.confidence;
      L.push(
        `- \`${s.source}\` --${s.relation}--> \`${s.target}\`  [${tag}]`,
        `  ${s.source_files[0]} → ${s.source_files[1]}${s.note ? `  _${s.note}_` : s.why ? `  _${s.why}_` : ""}`,
      );
    }
  else L.push("- None detected - all connections are within the same source files.");
  const hasCode = [...G.nodes.values()].some((n) => n.file_type === "code");
  if (hasCode) {
    const cycles = findImportCycles(G);
    L.push("", "## Import Cycles");
    if (cycles.length)
      for (const c of cycles) L.push(`- ${c.length}-file cycle: \`${[...c.cycle, c.cycle[0]].join(" -> ")}\``);
    else L.push("- None detected.");
  }
  if (G.hyperedges.length) {
    L.push("", "## Hyperedges (group relationships)");
    for (const h of G.hyperedges) L.push(`- **${h.label}** — ${h.nodes.join(", ")} [${h.confidence ?? "INFERRED"}]`);
  }
  L.push("", `## Communities (${r.communities.size} total, ${thin} thin omitted)`);
  for (const [cid, ns] of r.communities) {
    const rn = ns.filter(real);
    if (rn.length < min) continue;
    const disp = rn.slice(0, 8).map((n) => G.nodes.get(n)!.label);
    L.push(
      "",
      `### Community ${cid} - "${r.labels.get(cid) ?? `Community ${cid}`}"`,
      `Cohesion: ${(r.cohesion.get(cid) ?? 0).toFixed(2)}`,
      `Nodes (${rn.length}): ${disp.join(", ")}${rn.length > 8 ? ` (+${rn.length - 8} more)` : ""}`,
    );
  }
  const amb = [...G.edges()].filter((e) => e.confidence === "AMBIGUOUS");
  if (amb.length) {
    L.push("", "## Ambiguous Edges - Review These");
    for (const e of amb.slice(0, 50))
      L.push(
        `- \`${G.nodes.get(e.source)!.label}\` → \`${G.nodes.get(e.target)!.label}\`  [AMBIGUOUS]`,
        `  ${e.source_file ?? ""} · relation: ${e.relation}`,
      );
  }
  const isolated = [...G.nodes.keys()].filter((n) => G.degree(n) <= 1 && real(n) && !isContainsOnlyAstNode(G, n));
  if (isolated.length + thin > 0 || pct("AMBIGUOUS") > 20) {
    L.push("", "## Knowledge Gaps");
    if (isolated.length) {
      const semantic = [...G.nodes.values()].some((n) => ["document", "paper", "image"].includes(n.file_type));
      const rawIso = [...G.nodes.keys()].filter((n) => G.degree(n) <= 1).length;
      L.push(
        `- **${isolated.length} isolated node(s):** ${isolated
          .slice(0, 5)
          .map((n) => `\`${G.nodes.get(n)!.label}\``)
          .join(", ")}${isolated.length > 5 ? ` (+${isolated.length - 5} more)` : ""}`,
        `  These have ≤1 connection - ${semantic ? "possible missing edges or undocumented components" : "possible missing edges"}. (Counts symbols only; ${rawIso} node(s) total have ≤1 connection when file, concept and rationale nodes are included.)`,
      );
    }
    if (thin)
      L.push(
        `- **${thin} thin communities (<${min} nodes) omitted from report** — use graph_query to explore isolated nodes.`,
      );
    if (pct("AMBIGUOUS") > 20)
      L.push(
        `- **High ambiguity: ${pct("AMBIGUOUS")}% of edges are AMBIGUOUS.** Review the Ambiguous Edges section above.`,
      );
  }
  const qs = (r.questions ?? []).filter((q) => q.question);
  if (qs.length) {
    const main = qs.filter((q) => !q.low_confidence);
    const low = qs.filter((q) => q.low_confidence);
    L.push("", "## Suggested Questions");
    for (const q of main) L.push(`- **${q.question}**`, `  _${q.why}_`);
    if (low.length) {
      L.push("", "### Low-confidence Hints");
      for (const q of low) L.push(`- ${q.question}`, `  _${q.why}_`);
    }
  }
  return `${L.join("\n")}\n`;
}
