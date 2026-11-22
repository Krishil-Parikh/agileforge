// Promotion private → project (TA §13.4, plan P7-15): dedupe, conflict check against active notes, auto-accept
// when the evidence is code or a test, Scrum-Master review otherwise, quarantine for external sources, and
// `superseded_by` on the note being replaced.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type NoteMeta, type Provenance, parseNote, serializeNote } from "./frontmatter.ts";
import type { MemoryStore } from "./store.ts";
import { indexNote } from "./vault.ts";

export interface Proposal {
  /** Vault-relative target path, e.g. "decisions/dec-0007-use-postgres.md". */
  path: string;
  type: string;
  title: string;
  body: string;
  provenance: Provenance;
  evidence?: string[];
  /** Explicitly replaces this note (by vault path). */
  supersedes?: string;
  author: string;
  task?: string;
}

export type PromotionOutcome =
  | { status: "accepted"; path: string; superseded?: string }
  | { status: "duplicate"; path: string; of: string }
  | { status: "quarantined"; path: string }
  | { status: "needs_review"; path: string; conflictsWith: string; reason: string }
  | { status: "rejected"; reason: string };

const AUTO_ACCEPT: ReadonlySet<Provenance> = new Set(["qa_verified", "ast_extracted", "daemon"]);

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2);

/** Jaccard similarity over word sets (cheap, deterministic, no LLM). */
export function similarity(a: string, b: string): number {
  const A = new Set(norm(a));
  const B = new Set(norm(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

export const DUPLICATE_AT = 0.85;
export const CONFLICT_AT = 0.45;

export class Promoter {
  constructor(
    private readonly vaultDir: string,
    private readonly store: MemoryStore,
  ) {}

  private read(path: string) {
    const full = join(this.vaultDir, path);
    return existsSync(full) ? parseNote(readFileSync(full, "utf8")) : null;
  }

  private write(path: string, meta: Partial<NoteMeta> & { id: string; type: string }, body: string) {
    const full = join(this.vaultDir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, serializeNote(meta, body));
    indexNote(this.store, this.vaultDir, path);
  }

  /** Mark `oldPath` superseded by `newId` (keeps the file; status + valid_to + superseded_by change). */
  supersede(oldPath: string, newId: string): void {
    const n = this.read(oldPath);
    if (!n) return;
    const meta = { ...(n.meta ?? {}), status: "superseded", valid_to: new Date().toISOString(), superseded_by: newId };
    this.write(oldPath, meta as NoteMeta, n.body);
  }

  /** Same-type active notes whose text overlaps the proposal (candidates for duplicate/conflict). */
  private related(p: Proposal): Array<{ path: string; sim: number }> {
    const hits = this.store.searchFts([...new Set(norm(`${p.title} ${p.body}`))].slice(0, 24), 16);
    const seen = new Map<string, number>();
    for (const h of hits) {
      if (h.chunk.path === p.path || h.chunk.kind !== p.type) continue;
      const doc = this.read(h.chunk.path);
      if (!doc) continue;
      seen.set(h.chunk.path, Math.max(seen.get(h.chunk.path) ?? 0, similarity(`${p.title}\n${p.body}`, doc.body)));
    }
    return [...seen].map(([path, sim]) => ({ path, sim })).sort((a, b) => b.sim - a.sim);
  }

  propose(p: Proposal): PromotionOutcome {
    if (!p.body.trim()) return { status: "rejected", reason: "empty note" };
    if (p.path.includes("..") || !p.path.endsWith(".md")) return { status: "rejected", reason: "bad path" };
    const id = p.path.replace(/\.md$/, "").split("/").at(-1)!;
    const base = {
      id,
      type: p.type,
      title: p.title,
      provenance: p.provenance,
      ...(p.task ? { task: p.task } : {}),
      links: p.supersedes ? [`[[${p.supersedes.replace(/\.md$/, "").split("/").at(-1)}]]`] : [],
    };
    const body = p.body.trim().startsWith("#") ? p.body : `# ${p.title}\n\n${p.body}`;
    const related = this.related(p);
    const top = related[0];
    if (top && top.sim >= DUPLICATE_AT && !p.supersedes) return { status: "duplicate", path: p.path, of: top.path };
    if (p.provenance === "external_web") {
      this.write(p.path, { ...base, status: "quarantined" }, body);
      return { status: "quarantined", path: p.path };
    }
    const conflict = p.supersedes ? undefined : related.find((r) => r.sim >= CONFLICT_AT);
    if (conflict && !AUTO_ACCEPT.has(p.provenance)) {
      return {
        status: "needs_review",
        path: p.path,
        conflictsWith: conflict.path,
        reason: `overlaps an active ${p.type} note (similarity ${conflict.sim.toFixed(2)})`,
      };
    }
    if (
      !AUTO_ACCEPT.has(p.provenance) &&
      !p.supersedes &&
      p.provenance !== "sme_input" &&
      p.provenance !== "debate_judge"
    )
      return { status: "needs_review", path: p.path, conflictsWith: "", reason: "evidence is not code or a test" };
    this.write(p.path, base, body);
    const old = p.supersedes ?? (conflict ? conflict.path : undefined);
    if (old) this.supersede(old, id);
    return { status: "accepted", path: p.path, ...(old ? { superseded: old } : {}) };
  }

  /** Scrum Master / judge decision on a needs_review proposal. */
  review(p: Proposal, decision: "keep" | "supersede" | "reject", conflictsWith?: string): PromotionOutcome {
    if (decision === "reject") return { status: "rejected", reason: "rejected in review" };
    if (decision === "keep" && conflictsWith) return { status: "rejected", reason: `kept existing ${conflictsWith}` };
    return this.propose({ ...p, provenance: "debate_judge", ...(conflictsWith ? { supersedes: conflictsWith } : {}) });
  }

  /** A quarantined external fact confirmed by code, a test or the SME becomes active. */
  confirm(path: string, by: Provenance): boolean {
    const n = this.read(path);
    if (!n || n.meta?.status !== "quarantined") return false;
    this.write(path, { ...(n.meta as NoteMeta), status: "active", provenance: by }, n.body);
    return true;
  }
}
