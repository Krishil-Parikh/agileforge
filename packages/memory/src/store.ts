// project_memory.sqlite (TA §13.1, plan P7-09): FTS5 always; vectors only when an embedder exists.
// Each vector row records embed_model + dim, and search only ever compares vectors from the *current* model,
// so switching embedders (or getting one for the first time) never mixes incompatible spaces.
// Vectors are stored as Float32 BLOBs and scored by brute-force cosine: project vaults are thousands of chunks,
// not millions, and this needs no native extension (sqlite-vec is optional acceleration, not a requirement).
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface Chunk {
  id: string;
  path: string; // vault-relative path of the source note
  heading: string;
  text: string;
  tokens: number;
  kind: string; // note type from frontmatter (decision, doc, source, dataset, graph, ...)
  status: string; // active | superseded | quarantined
  updatedAt: number;
}

export interface Hit {
  chunk: Chunk;
  score: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chunks (
  id TEXT PRIMARY KEY, path TEXT NOT NULL, heading TEXT NOT NULL, text TEXT NOT NULL, tokens INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'note', status TEXT NOT NULL DEFAULT 'active', updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(heading, text, path UNINDEXED, tokenize='porter unicode61');
CREATE TABLE IF NOT EXISTS vectors (
  chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE, embed_model TEXT NOT NULL, dim INTEGER NOT NULL,
  vec BLOB NOT NULL, PRIMARY KEY (chunk_id, embed_model)
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

interface Row {
  id: string;
  path: string;
  heading: string;
  text: string;
  tokens: number;
  kind: string;
  status: string;
  updated_at: number;
}
const toChunk = (r: Row): Chunk => ({
  id: r.id,
  path: r.path,
  heading: r.heading,
  text: r.text,
  tokens: r.tokens,
  kind: r.kind,
  status: r.status,
  updatedAt: r.updated_at,
});

/** FTS5 MATCH syntax is strict; quote every term so user/agent text can never be a syntax error. */
export function ftsQuery(terms: string[]): string {
  const clean = [...new Set(terms.map((t) => t.replace(/"/g, "").trim()).filter((t) => t.length > 1))];
  return clean.map((t) => `"${t}"`).join(" OR ");
}

export class MemoryStore {
  readonly db: Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true });
    this.db.run("PRAGMA journal_mode=WAL");
    this.db.run("PRAGMA foreign_keys=ON");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  /** Replace every chunk of one note (idempotent re-index). */
  replaceNote(path: string, chunks: Omit<Chunk, "path">[]): void {
    this.db.transaction(() => {
      this.deleteNote(path);
      const ins = this.db.prepare(
        "INSERT INTO chunks (id,path,heading,text,tokens,kind,status,updated_at) VALUES (?,?,?,?,?,?,?,?)",
      );
      const fts = this.db.prepare("INSERT INTO chunks_fts (rowid, heading, text, path) VALUES (?,?,?,?)");
      for (const c of chunks) {
        const r = ins.run(c.id, path, c.heading, c.text, c.tokens, c.kind, c.status, c.updatedAt);
        fts.run(r.lastInsertRowid, c.heading, c.text, path);
      }
    })();
  }

  deleteNote(path: string): void {
    const rows = this.db.query<{ rowid: number }, [string]>("SELECT rowid FROM chunks WHERE path=?").all(path);
    for (const r of rows) this.db.run("DELETE FROM chunks_fts WHERE rowid=?", [r.rowid]);
    this.db.run("DELETE FROM chunks WHERE path=?", [path]);
  }

  setStatus(path: string, status: string): void {
    this.db.run("UPDATE chunks SET status=? WHERE path=?", [status, path]);
  }

  notes(): string[] {
    return this.db
      .query<{ path: string }, []>("SELECT DISTINCT path FROM chunks ORDER BY path")
      .all()
      .map((r) => r.path);
  }

  get(id: string): Chunk | undefined {
    const r = this.db.query<Row, [string]>("SELECT * FROM chunks WHERE id=?").get(id);
    return r ? toChunk(r) : undefined;
  }

  count(): number {
    return this.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM chunks").get()!.n;
  }

  /** BM25 keyword search (lower bm25 = better; we return a positive score, higher = better). */
  searchFts(terms: string[], k: number, opts: { includeQuarantined?: boolean } = {}): Hit[] {
    const q = ftsQuery(terms);
    if (!q) return [];
    const rows = this.db
      .query<Row & { rank: number }, [string, number]>(
        `SELECT c.*, bm25(chunks_fts) AS rank FROM chunks_fts JOIN chunks c ON c.rowid = chunks_fts.rowid
         WHERE chunks_fts MATCH ? ${opts.includeQuarantined ? "" : "AND c.status='active'"} ORDER BY rank LIMIT ?`,
      )
      .all(q, k);
    return rows.map((r) => ({ chunk: toChunk(r), score: -r.rank }));
  }

  putVectors(model: string, rows: Array<{ chunkId: string; vec: number[] }>): void {
    const st = this.db.prepare("INSERT OR REPLACE INTO vectors (chunk_id, embed_model, dim, vec) VALUES (?,?,?,?)");
    this.db.transaction(() => {
      for (const r of rows) st.run(r.chunkId, model, r.vec.length, new Uint8Array(new Float32Array(r.vec).buffer));
    })();
  }

  /** Chunks with no vector for `model` (drives the background re-embed job). */
  missingVectors(model: string, limit = 64): Chunk[] {
    return this.db
      .query<Row, [string, number]>(
        "SELECT c.* FROM chunks c WHERE NOT EXISTS (SELECT 1 FROM vectors v WHERE v.chunk_id=c.id AND v.embed_model=?) LIMIT ?",
      )
      .all(model, limit)
      .map(toChunk);
  }

  vectorCount(model: string): number {
    return this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM vectors WHERE embed_model=?").get(model)!
      .n;
  }

  searchVec(query: number[], model: string, k: number): Hit[] {
    const rows = this.db
      .query<Row & { vec: Uint8Array; dim: number }, [string, number]>(
        "SELECT c.*, v.vec, v.dim FROM vectors v JOIN chunks c ON c.id=v.chunk_id WHERE v.embed_model=? AND v.dim=? AND c.status='active'",
      )
      .all(model, query.length);
    const qn = Math.hypot(...query) || 1;
    const scored = rows.map((r) => {
      const v = new Float32Array(r.vec.buffer, r.vec.byteOffset, r.dim);
      let dot = 0;
      let vn = 0;
      for (let i = 0; i < r.dim; i++) {
        dot += v[i]! * query[i]!;
        vn += v[i]! * v[i]!;
      }
      return { chunk: toChunk(r), score: dot / (qn * (Math.sqrt(vn) || 1)) };
    });
    return scored.sort((a, b) => b.score - a.score).slice(0, k);
  }

  getMeta(key: string): string | undefined {
    return this.db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key=?").get(key)?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?,?)", [key, value]);
  }
}
