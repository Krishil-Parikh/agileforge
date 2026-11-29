// DocsDraft + SMEReview phase runners (plan P8-18; TA §15.2–15.3, DESIGN §6.7). DocsDraft generates
// PRD → TA → DESIGN (P8-13) through the mermaid fix loop (P8-14) and the consistency fix loop (P8-15), stores
// every version in the vault (P8-16) and registers DocumentRows. SMEReview watches the approve /
// request-changes / edit-myself state written by the documents API (P8-17): approved → sprint_planning,
// unresolved comments → back to docs_draft for a revision pass.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type DocAuthor,
  type DocKind,
  DocReview,
  type DocSet,
  type FsLike,
  fixConsistency,
  fixMermaid,
  generateDoc,
  getDoc,
  isApproved,
  putDoc,
  type SectionComment,
} from "@agileforge/docs";
import type { LLMClient, Profile } from "@agileforge/llm";
import { ceremony } from "./ceremony.ts";
import type { ProjectRuntime } from "./hub.ts";
import { ingestReport, vaultDir } from "./ingesting.ts";
import type { PhaseOutcome, PhaseRunner } from "./lifecycle.ts";
import { readProjectInput } from "./team.ts";

export interface DocsPhaseOptions {
  llm: LLMClient;
  /** Author profiles per document (TA §15.2: SM+architect PRD, architect TA, architect+FE DESIGN). */
  authors?: Partial<Record<DocKind, Profile>>;
}

const FILE: Record<DocKind, string> = { PRD: "PRD.md", TA: "TECHNICAL_APPROACH.md", DESIGN: "DESIGN.md" };
const ROW_KIND: Record<DocKind, "prd" | "technical_approach" | "design"> = {
  PRD: "prd",
  TA: "technical_approach",
  DESIGN: "design",
};
const KEY: Record<DocKind, keyof DocSet> = { PRD: "prd", TA: "ta", DESIGN: "design" };
const ALL: DocKind[] = ["PRD", "TA", "DESIGN"];

export const docsFs = (rt: ProjectRuntime): FsLike => ({
  read: (path) => {
    try {
      return readFileSync(join(rt.project.repo_path, path), "utf8");
    } catch {
      return null;
    }
  },
  write: (path, content) => {
    const to = join(rt.project.repo_path, path);
    mkdirSync(join(to, ".."), { recursive: true });
    writeFileSync(to, content, "utf8");
  },
  list: (dir) => {
    try {
      return readdirSync(join(rt.project.repo_path, dir));
    } catch {
      return [];
    }
  },
});

export function loadReview(rt: ProjectRuntime): DocReview {
  try {
    const raw = readFileSync(join(vaultDir(rt), "docs", "review.json"), "utf8");
    return DocReview.restore(JSON.parse(raw) as SectionComment[]);
  } catch {
    return new DocReview();
  }
}

export function saveReview(rt: ProjectRuntime, rv: DocReview): void {
  const to = join(vaultDir(rt), "docs", "review.json");
  mkdirSync(join(to, ".."), { recursive: true });
  writeFileSync(to, JSON.stringify(rv.comments, null, 1), "utf8");
}

/**
 * What the SME uploaded, as authors must read it: every source document (vault `sources/*.md`) and dataset profile
 * (vault `datasets/*.md`), frontmatter stripped, each capped. Live run: authors only saw dataset *names*, so the PRD
 * dropped every data rule from product-notes.md (empty status = want, DONE = done, empty pages = unknown, …).
 */
export function smeMaterials(rt: ProjectRuntime, perFile = 8_000, total = 32_000): string {
  const out: string[] = [];
  let used = 0;
  for (const [dir, label] of [
    ["sources", "SME document"],
    ["datasets", "Dataset profile"],
  ] as const) {
    let files: string[] = [];
    try {
      files = readdirSync(join(vaultDir(rt), dir))
        .filter((f) => f.endsWith(".md"))
        .sort();
    } catch {}
    for (const f of files) {
      if (used >= total) break;
      let body = "";
      try {
        body = readFileSync(join(vaultDir(rt), dir, f), "utf8")
          .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
          .trim();
      } catch {
        continue;
      }
      const text = body.slice(0, Math.min(perFile, total - used));
      used += text.length;
      out.push(`### ${label}: ${f.replace(/\.md$/, "")}\n${text}${text.length < body.length ? "\n…(truncated)" : ""}`);
    }
  }
  return out.join("\n\n");
}

/** One model call per draft/fix; the purpose ("doc-ta", "doc-consistency:TA"…) selects the author profile. */
function makeAuthor(rt: ProjectRuntime, opts: DocsPhaseOptions, signal?: AbortSignal): DocAuthor {
  const profileFor = (purpose: string): Profile => {
    const kind = (purpose.split(":")[0] ?? "").replace("doc-", "").toUpperCase();
    return (opts.authors?.[kind as DocKind] ?? "architect") as Profile;
  };
  return {
    render: (name, vars) => ceremony(name, vars),
    write: async (prompt, purpose) => {
      const r = await opts.llm.complete({
        profile: profileFor(purpose),
        messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
        ...(signal ? { signal } : {}),
        attribution: { projectId: rt.id, agentId: "orchestrator", purpose },
      });
      return r.message.content
        .filter((c) => c.type === "text")
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("");
    },
  };
}

function registerDoc(rt: ProjectRuntime, kind: DocKind, version: number, content: string): void {
  const id = `doc-${ROW_KIND[kind]}-v${version}`;
  if (rt.repos.documents.get(id)) return;
  rt.tx(() =>
    rt.repos.documents.insert({
      id,
      project_id: rt.id,
      kind: ROW_KIND[kind],
      version,
      path: `.team-memory/docs/${FILE[kind]}`,
      status: "in_review",
      content_sha256: createHash("sha256").update(content).digest("hex"),
      approved_at: null,
    }),
  );
}

export function docsDraftRunner(opts: DocsPhaseOptions): PhaseRunner {
  return {
    phase: "docs_draft",
    async run({ rt, signal }): Promise<PhaseOutcome> {
      const wiz = readProjectInput<{ constraints?: string }>(rt, "wizard", {});
      const report = ingestReport(rt);
      const ruling = readProjectInput<{ decisions: { question: string; decision: string; confidence: number }[] }>(
        rt,
        "kickoff_ruling",
        { decisions: [] },
      );
      const input = {
        projectName: rt.project.name,
        problem: rt.project.problem_statement,
        constraints: wiz.constraints || "(none stated)",
        decisions:
          ruling.decisions.map((d) => `${d.question} → ${d.decision} (${d.confidence.toFixed(2)})`).join("\n") ||
          "(no ruling recorded)",
        context: report
          ? `stack: ${report.stack.tags.join(", ")}; ${report.graph.nodes} graph nodes; datasets: ${report.datasets.map((d) => d.name).join(", ") || "none"}`
          : "(no ingestion report)",
      };
      const materials = smeMaterials(rt);
      if (materials)
        input.context +=
          "\n\nSME materials (authoritative: every rule, data note and layout detail below must be reflected in the " +
          `requirements, approach or design):\n\n${materials}`;
      const author = makeAuthor(rt, opts, signal);
      const fs = docsFs(rt);
      // Open SME comments steer this pass (a lightweight doc-revise: the authors regenerate with the asks listed).
      const review = loadReview(rt);
      const open = review.openRequests();
      if (open.length)
        input.decisions += `\n\nSME change requests (address every one):\n${open.map((c) => `- [${c.doc} / ${c.section}] ${c.text}`).join("\n")}`;
      const docs = {} as DocSet;
      // A doc the SME already approved is read-only (putDoc refuses it): keep it as written and revise only the
      // others against it. Live run: the SME approved DESIGN, asked for PRD/TA changes, and every revision pass
      // failed with "approved doc is read-only: DESIGN.md".
      const locked = (kind: DocKind) => isApproved(fs, FILE[kind]) && getDoc(fs, FILE[kind]) !== null;
      for (const kind of ALL) {
        if (locked(kind)) {
          docs[KEY[kind]] = getDoc(fs, FILE[kind])!;
          continue;
        }
        let content = await generateDoc(kind, author, input, {
          ...(docs.prd ? { prd: docs.prd } : {}),
          ...(docs.ta ? { ta: docs.ta } : {}),
        });
        content = (await fixMermaid(content, FILE[kind], author, { maxRetries: 2 })).md;
        docs[KEY[kind]] = content;
      }
      const fixed = await fixConsistency(docs, author, { maxRounds: 2 });
      for (const kind of ALL) {
        if (locked(kind)) continue;
        const content = fixed.docs[KEY[kind]];
        const version = putDoc(fs, FILE[kind], content);
        registerDoc(rt, kind, version, content);
      }
      // Open SME comments were the brief for this pass; mark them addressed.
      let changed = false;
      for (const c of review.openRequests()) {
        review.resolve(c.id);
        changed = true;
      }
      if (changed) saveReview(rt, review);
      return {
        next: "sme_review",
        detail: fixed.remaining.length ? `drafted with ${fixed.remaining.length} open findings` : "drafted clean",
      };
    },
  };
}

export function smeReviewRunner(): PhaseRunner {
  return {
    phase: "sme_review",
    async run({ rt }): Promise<PhaseOutcome> {
      const fs = docsFs(rt);
      const files = ALL.map((k) => FILE[k]);
      if (files.some((f) => getDoc(fs, f) === null)) return { next: "docs_draft", detail: "documents missing" };
      if (loadReview(rt).openRequests().length) return { next: "docs_draft", detail: "SME change requests open" };
      if (files.every((f) => isApproved(fs, f))) return { next: "sprint_planning", detail: "all approved" };
      rt.emit({
        type: "project.waiting",
        payload: {
          reason: "review and approve the PRD, technical approach and design",
          hint: `press 5 in the app, or run: virtualpod docs open prd -p ${rt.project.name}, then virtualpod docs approve -p ${rt.project.name}`,
        },
      });
      return { detail: "waiting for SME on the Documents screen" };
    },
  };
}
