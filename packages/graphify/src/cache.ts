// Port of graphify/cache.py (AST cache): per-file extraction results keyed by the sha256 of the file's bytes
// plus an extractor schema version, stored under <out>/cache/ast/. Unchanged files are never re-parsed, which is
// what makes `update` after a merge cheap (TA §12.4 staleness rule).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const AST_SCHEMA = "af-1";

export function fileHash(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export class AstCache {
  private dir: string;
  hits = 0;
  misses = 0;

  constructor(outDir: string) {
    this.dir = join(outDir, "cache", "ast", AST_SCHEMA);
    mkdirSync(this.dir, { recursive: true });
  }

  private key(file: string, hash: string): string {
    return join(this.dir, `${createHash("sha1").update(`${file}\u0000${hash}`).digest("hex")}.json`);
  }

  get<T>(file: string, hash: string): T | null {
    const k = this.key(file, hash);
    if (!existsSync(k)) {
      this.misses++;
      return null;
    }
    try {
      const v = JSON.parse(readFileSync(k, "utf8")) as T;
      this.hits++;
      return v;
    } catch {
      this.misses++;
      return null;
    }
  }

  put(file: string, hash: string, value: unknown): void {
    try {
      writeFileSync(this.key(file, hash), JSON.stringify(value));
    } catch {
      // the cache is an optimisation; never fail a build on it
    }
  }
}
