import { NotFoundError } from "@agileforge/shared";
import type { SqlValue, Store } from "./db.ts";

type Bindings = Record<string, SqlValue>;

/** Generic typed table access. Column names come from row types, never from user input. */
export class Table<Row extends object, K extends keyof Row & string> {
  constructor(
    protected readonly store: Store,
    readonly name: string,
    readonly key: K,
  ) {}

  insert(row: Row): Row {
    const cols = Object.keys(row);
    this.store.run(
      `INSERT INTO ${this.name} (${cols.join(", ")}) VALUES (${cols.map((c) => `$${c}`).join(", ")})`,
      row as unknown as Bindings,
    );
    return row;
  }

  get(id: Row[K]): Row | undefined {
    return this.store.get<Row>(`SELECT * FROM ${this.name} WHERE ${this.key} = $id`, { id: id as SqlValue });
  }

  require(id: Row[K]): Row {
    const r = this.get(id);
    if (!r) throw new NotFoundError(this.name, String(id));
    return r;
  }

  update(id: Row[K], patch: Partial<Row>): Row {
    const cols = Object.keys(patch).filter((c) => c !== this.key);
    if (cols.length) {
      this.store.run(
        `UPDATE ${this.name} SET ${cols.map((c) => `${c} = $${c}`).join(", ")} WHERE ${this.key} = $__id`,
        { ...(patch as unknown as Bindings), __id: id as SqlValue },
      );
    }
    return this.require(id);
  }

  where(filter: Partial<Row> = {}, orderBy?: string): Row[] {
    const cols = Object.keys(filter);
    const clause = cols.length ? ` WHERE ${cols.map((c) => `${c} = $${c}`).join(" AND ")}` : "";
    const order = orderBy ? ` ORDER BY ${orderBy}` : "";
    return this.store.all<Row>(`SELECT * FROM ${this.name}${clause}${order}`, filter as unknown as Bindings);
  }

  delete(id: Row[K]): void {
    this.store.run(`DELETE FROM ${this.name} WHERE ${this.key} = $id`, { id: id as SqlValue });
  }
}
