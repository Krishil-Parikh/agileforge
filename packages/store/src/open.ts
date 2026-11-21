import { Store } from "./db.ts";
import { migrate } from "./migrate.ts";

/** Opens (creating if needed) a project's control.sqlite and brings its schema up to date. */
export function openControlStore(path: string, migrationsDir?: string): Store {
  const store = new Store(path);
  migrate(store, migrationsDir);
  return store;
}
