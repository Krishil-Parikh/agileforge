// Documents API (plan P8-17; DESIGN §6.7): read/version documents, per-section comments, $EDITOR re-ingest with
// re-validation, request-changes (approval card), approve with the sme_docs_approved checkpoint once all three
// are locked. Files live in the project vault under `.team-memory/docs/` (see @agileforge/docs versions).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  approveDoc,
  checkConsistency,
  checkMermaid,
  checkSections,
  DOCS_DIR,
  type DocKind,
  DocReview,
  type DocSet,
  diffLines,
  type FsLike,
  getDoc,
  isApproved,
  putDoc,
  resolveValidator,
  sectionNames,
  unapproveDoc,
} from "@agileforge/docs";
import type { ProjectRuntime } from "@agileforge/orchestrator";
import { AppError, ConflictError, NotFoundError } from "@agileforge/shared";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

const KINDS: Record<string, DocKind> = {
  PRD: "PRD",
  "PRD.md": "PRD",
  TA: "TA",
  TECHNICAL_APPROACH: "TA",
  "TECHNICAL_APPROACH.md": "TA",
  DESIGN: "DESIGN",
  "DESIGN.md": "DESIGN",
};
/** "prd", "PRD", "prd.md", "technical_approach" … all resolve (the CLI and TUI say `prd`; live run 404). */
const kindOf = (k: string | undefined): DocKind | undefined => KINDS[(k ?? "").toUpperCase().replace(/\.MD$/, ".md")];
const FILE: Record<DocKind, string> = { PRD: "PRD.md", TA: "TECHNICAL_APPROACH.md", DESIGN: "DESIGN.md" };
const SETKEY: Record<DocKind, keyof DocSet> = { PRD: "prd", TA: "ta", DESIGN: "design" };
const ALL_DOCS: DocKind[] = ["PRD", "TA", "DESIGN"];

class NodeFs implements FsLike {
  constructor(readonly root: string) {}
  private abs(path: string): string {
    return join(this.root, path);
  }
  read(path: string): string | null {
    try {
      return readFileSync(this.abs(path), "utf8");
    } catch {
      return null;
    }
  }
  write(path: string, content: string): void {
    const to = this.abs(path);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, content, "utf8");
  }
  list(dir: string): string[] {
    try {
      return readdirSync(this.abs(dir));
    } catch {
      return [];
    }
  }
}

export interface DocumentsDeps {
  getRt(id: string): ProjectRuntime;
  /** Wire to requestApproval in server.ts; returns the approval row id. */
  approval(rt: ProjectRuntime, kind: string, title: string, payload: Record<string, unknown>): string;
  /** Wire to takeCheckpoint; awaited on the final approve. */
  checkpoint(rt: ProjectRuntime, kind: string, label: string): Promise<string | null> | string | null;
  /** Called after a review action so a waiting sme_review runner re-evaluates (wire to driver.advance). */
  nudge?: (rt: ProjectRuntime) => void;
  /** Close pending approvals of `kind` (the "changes requested" cards once every doc is approved). */
  closeApprovals?: (rt: ProjectRuntime, kind: string, reason: string) => void;
}

const docsFs = (rt: ProjectRuntime): NodeFs => new NodeFs(rt.project.repo_path);
const REVIEW_FILE = `${DOCS_DIR}/review.json`;

function loadReview(fs: NodeFs): DocReview {
  const raw = fs.read(REVIEW_FILE);
  if (!raw) return new DocReview();
  try {
    return DocReview.restore(JSON.parse(raw) as never);
  } catch {
    return new DocReview();
  }
}
function saveReview(fs: NodeFs, rv: DocReview): void {
  fs.write(REVIEW_FILE, JSON.stringify(rv.comments, null, 1));
}
function loadDocs(fs: NodeFs): DocSet {
  return {
    prd: getDoc(fs, "PRD.md") ?? "",
    ta: getDoc(fs, "TECHNICAL_APPROACH.md") ?? "",
    design: getDoc(fs, "DESIGN.md") ?? "",
  };
}

export function documentsRoutes(r: HttpRouter, deps: DocumentsDeps): void {
  r.get("/projects/:id/documents/:kind", async (_req, p, url) => {
    const kind = kindOf(p.kind);
    if (!kind) throw new NotFoundError("document kind", p.kind ?? "");
    const rt = deps.getRt(p.id!);
    const fs = docsFs(rt);
    const file = FILE[kind];
    const vA = url.searchParams.get("diffA");
    const vB = url.searchParams.get("diffB");
    if (vA && vB) {
      const a = getDoc(fs, file, Number(vA));
      const b = getDoc(fs, file, Number(vB));
      if (a === null || b === null) throw new NotFoundError("document version", `${file} v${vA}/v${vB}`);
      return json({ file, diffA: Number(vA), diffB: Number(vB), diff: diffLines(a, b) });
    }
    const content = url.searchParams.get("v") ? getDoc(fs, file, Number(url.searchParams.get("v"))) : getDoc(fs, file);
    if (content === null) throw new NotFoundError("document", file);
    const versions = fs
      .list(`${DOCS_DIR}/versions/${file}`)
      .map((f) => Number(/v(\d+)\.md$/.exec(f)?.[1]))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const review = loadReview(fs);
    // `?brief`: what a live screen polls — the validators below take seconds per document.
    if (url.searchParams.has("brief"))
      return json({
        kind: file,
        content,
        version: versions.at(-1) ?? 0,
        approved: isApproved(fs, file),
        openRequests: review.openRequests(file).length,
      });
    const validator = await resolveValidator();
    return json({
      kind: file,
      content,
      version: versions.at(-1) ?? 0,
      approved: isApproved(fs, file),
      sections: sectionNames(content),
      comments: review.comments.filter((c) => c.doc === file),
      openRequests: review.openRequests(file).length,
      consistency: checkConsistency(loadDocs(fs)).filter((f) => f.doc === kind),
      mermaid: { standard: validator.name, problems: await checkMermaid(content, validator) },
    });
  });

  r.post("/projects/:id/documents/:kind/review", async (req, p) => {
    const kind = kindOf(p.kind);
    if (!kind) throw new NotFoundError("document kind", p.kind ?? "");
    const rt = deps.getRt(p.id!);
    const fs = docsFs(rt);
    const file = FILE[kind];
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "");
    const review = loadReview(fs);

    if (action === "comment") {
      const c = review.comment(file, String(body.section ?? ""), String(body.text ?? ""), String(body.author ?? "sme"));
      saveReview(fs, review);
      return json(c, 201);
    }
    if (action === "resolve") {
      review.resolve(String(body.id ?? ""));
      saveReview(fs, review);
      return json({ resolved: body.id });
    }
    if (action === "edit") {
      if (isApproved(fs, file)) throw new ConflictError(`approved doc is read-only: ${file} (unapprove first)`);
      const content = String(body.content ?? "");
      if (!content.trim()) throw new AppError("bad_request", "edit needs non-empty content");
      const version = putDoc(fs, file, content);
      const validator = await resolveValidator();
      return json({
        version,
        sections: checkSections(kind, content),
        mermaid: await checkMermaid(content, validator),
        consistency: checkConsistency(loadDocs(fs)),
      });
    }
    if (action === "request-changes") {
      if (isApproved(fs, file)) unapproveDoc(fs, file);
      const open = review.openRequests(file);
      const id = deps.approval(rt, "sme_doc_review", `Changes requested: ${file}`, {
        why: String(body.text ?? "SME requested changes"),
        dedupeKey: `docs:${file}`,
        evidence: open.map((c) => `${c.id}:${c.section}`),
        options: [
          { id: "revised", label: "Authors will revise" },
          { id: "dismiss", label: "Dismiss the request" },
        ],
      });
      deps.nudge?.(rt);
      return json({ approval: id, openRequests: open.length });
    }
    if (action === "approve") {
      approveDoc(fs, file);
      const allApproved = ALL_DOCS.every((k) => isApproved(fs, FILE[k]));
      const checkpointId = allApproved
        ? await deps.checkpoint(rt, "sme_docs_approved", "SME approved documents")
        : null;
      // Live run: two "Changes requested" cards stayed pending (and counted on the badge) after the SME approved
      // the revised docs; approving every doc answers them.
      if (allApproved) deps.closeApprovals?.(rt, "sme_doc_review", "documents approved");
      deps.nudge?.(rt);
      return json({ approved: file, allApproved, checkpoint: checkpointId });
    }
    if (action === "unapprove") {
      unapproveDoc(fs, file);
      deps.nudge?.(rt);
      return json({ unapproved: file });
    }
    throw new NotFoundError("review action", action);
  });
}
