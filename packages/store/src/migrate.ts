import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./db.ts";

export const DEFAULT_MIGRATIONS_DIR = join(import.meta.dir, "..", "..", "..", "migrations");

/** Applies `NNNN_name.sql` files in order, each once, each in its own transaction. Returns applied names. */
export function migrate(store: Store, dir: string = DEFAULT_MIGRATIONS_DIR): string[] {
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)",
  );
  const done = new Set(store.all<{ name: string }>("SELECT name FROM schema_migrations").map((r) => r.name));
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
  const applied: string[] = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = readFileSync(join(dir, f), "utf8");
    store.tx(() => {
      store.db.exec(sql);
      store.run("INSERT INTO schema_migrations (name, applied_at) VALUES ($n, $t)", { n: f, t: Date.now() });
    });
    applied.push(f);
  }
  return applied;
}
