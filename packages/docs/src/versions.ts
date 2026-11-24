// Document versions, diffs and review (plan P8-16; DESIGN §8.1): every save writes `.team-memory/docs/<name>` +
// an immutable copy under `versions/`; approved docs become read-only at the store level; reviewers comment per
// `##` section and open change requests; a line diff powers the TUI version compare. All I/O goes through an
// injected `FsLike` so `docs` stays off process/filesystem deps (TA §6.3) and tests use a Map.
export const DOCS_DIR = ".team-memory/docs";
const APPROVALS = `${DOCS_DIR}/approved.json`;

export interface FsLike {
  read(path: string): string | null;
  write(path: string, content: string): void;
  list(dir: string): string[];
}

export function versionPath(name: string, v: number): string {
  return `${DOCS_DIR}/versions/${name}/v${v}.md`;
}

export function nextVersion(fs: FsLike, name: string): number {
  const dir = `${DOCS_DIR}/versions/${name}`;
  let max = 0;
  for (const f of fs.list(dir)) {
    const m = /v(\d+)\.md$/.exec(f);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

function approvedSet(fs: FsLike): Set<string> {
  const raw = fs.read(APPROVALS);
  if (!raw) return new Set();
  try {
    return new Set(JSON.parse(raw) as string[]);
  } catch {
    return new Set();
  }
}

export const isApproved = (fs: FsLike, name: string): boolean => approvedSet(fs).has(name);

/** Write the live copy + a versioned copy. Returns the version number. */
export function putDoc(fs: FsLike, name: string, content: string): number {
  if (isApproved(fs, name)) throw new Error(`approved doc is read-only: ${name}`);
  const v = nextVersion(fs, name);
  fs.write(versionPath(name, v), content);
  fs.write(`${DOCS_DIR}/${name}`, content);
  return v;
}

export function getDoc(fs: FsLike, name: string, v?: number): string | null {
  return v ? fs.read(versionPath(name, v)) : fs.read(`${DOCS_DIR}/${name}`);
}

/** Call only from the SME approve action; afterwards every agent-side putDoc throws. */
export function approveDoc(fs: FsLike, name: string): void {
  const set = approvedSet(fs);
  set.add(name);
  fs.write(APPROVALS, JSON.stringify([...set], null, 0));
}

export function unapproveDoc(fs: FsLike, name: string): void {
  const set = approvedSet(fs);
  if (!set.delete(name)) throw new Error(`not approved: ${name}`);
  fs.write(APPROVALS, JSON.stringify([...set], null, 0));
}

// ── sections + review ─────────────────────────────────────────────────────────────

export interface Section {
  heading: string;
  body: string;
}

/** Split on `## ` headings; sections[0] carries any preamble under an empty heading. */
export function splitSections(md: string): Section[] {
  const parts = md.split(/\n(?=## )/);
  const out: Section[] = [];
  for (const part of parts) {
    if (part.startsWith("## ")) {
      const nl = part.indexOf("\n");
      out.push({ heading: part.slice(3, nl < 0 ? undefined : nl).trim(), body: nl < 0 ? "" : part.slice(nl + 1) });
    } else out.push({ heading: "", body: part });
  }
  return out;
}

export const sectionNames = (md: string): string[] =>
  splitSections(md)
    .filter((s) => s.heading)
    .map((s) => s.heading);

export function replaceSection(md: string, heading: string, newBody: string): string {
  const secs = splitSections(md);
  const i = secs.findIndex((s) => s.heading.toLowerCase() === heading.toLowerCase());
  if (i < 0) throw new Error(`no such section: ${heading}`);
  secs[i] = { heading: secs[i]!.heading, body: newBody };
  return secs.map((s) => (s.heading ? `## ${s.heading}\n${s.body}` : s.body)).join("\n");
}

export interface SectionComment {
  id: string;
  doc: string;
  section: string;
  text: string;
  author: string;
  ts: number;
  resolved: boolean;
}

export class DocReview {
  readonly comments: SectionComment[] = [];
  private n = 0;

  comment(doc: string, section: string, text: string, author = "sme", ts = Date.now()): SectionComment {
    const c: SectionComment = { id: `rc-${++this.n}`, doc, section, text, author, ts, resolved: false };
    this.comments.push(c);
    return c;
  }

  /** A change request is exactly an unresolved comment (drives doc-revise in the phase runner). */
  openRequests(doc?: string): SectionComment[] {
    return this.comments.filter((c) => !c.resolved && (!doc || c.doc === doc));
  }

  resolve(id: string): void {
    const c = this.comments.find((x) => x.id === id);
    if (!c) throw new Error(`no such comment: ${id}`);
    c.resolved = true;
  }

  /** Rebuild a review from persisted JSON (the daemon stores comments next to the docs). */
  static restore(saved: SectionComment[]): DocReview {
    const rv = new DocReview();
    for (const c of saved) {
      rv.comments.push({ ...c });
      const n = Number(/^rc-(\d+)$/.exec(c.id)?.[1]);
      if (Number.isFinite(n) && n > rv.n) rv.n = n;
    }
    return rv;
  }
}

// ── diff (version compare) ────────────────────────────────────────────────────────

/** Unified-style line diff with 3 lines of context; LCS backtrace, no deps. */
export function diffLines(a: string, b: string, context = 3): string[] {
  const al = a.split("\n");
  const bl = b.split("\n");
  const n = al.length;
  const m = bl.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i]![j] = al[i] === bl[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const ops: { t: " " | "+" | "-"; line: string; i: number; j: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (al[i] === bl[j]) {
      ops.push({ t: " ", line: al[i]!, i, j });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      ops.push({ t: "-", line: al[i]!, i, j });
      i++;
    } else {
      ops.push({ t: "+", line: bl[j]!, i, j });
      j++;
    }
  }
  while (i < n) {
    ops.push({ t: "-", line: al[i]!, i, j });
    i++;
  }
  while (j < m) {
    ops.push({ t: "+", line: bl[j]!, i, j });
    j++;
  }

  const keep = new Set<number>();
  ops.forEach((op, k) => {
    if (op.t === " ") return;
    for (let d = -context; d <= context; d++) if (k + d >= 0 && k + d < ops.length) keep.add(k + d);
  });

  const out: string[] = [];
  let prev = -2;
  for (let k = 0; k < ops.length; k++) {
    if (!keep.has(k)) continue;
    const op = ops[k]!;
    if (k !== prev + 1) out.push(`@@ -${op.i + 1} +${op.j + 1} @@`);
    out.push(op.t === " " ? ` ${op.line}` : `${op.t}${op.line}`);
    prev = k;
  }
  return out;
}
