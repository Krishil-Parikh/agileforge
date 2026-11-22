// Dataset profiles (TA §12.3, plan P7-07): DuckDB DESCRIBE + SUMMARIZE → .team-memory/datasets/<name>.md, and a
// read-only `dataset_query`. Large files are profiled on a reservoir sample so ingestion stays fast.
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";

export const DATASET_EXTENSIONS = new Set([
  ".csv",
  ".tsv",
  ".parquet",
  ".json",
  ".jsonl",
  ".ndjson",
  ".xlsx",
  ".sqlite",
  ".db",
]);
const SAMPLE_OVER_BYTES = 200 * 1024 * 1024;

interface Conn {
  run(sql: string): Promise<unknown>;
  runAndReadAll(sql: string): Promise<{ getRowObjectsJson(): Record<string, unknown>[] }>;
  closeSync?(): void;
}

async function connect(): Promise<{ conn: Conn; close: () => void }> {
  const { DuckDBInstance } = (await import("@duckdb/node-api")) as unknown as {
    DuckDBInstance: { create(path: string): Promise<{ connect(): Promise<Conn>; closeSync?(): void }> };
  };
  const db = await DuckDBInstance.create(":memory:");
  const conn = await db.connect();
  return {
    conn,
    close: () => {
      conn.closeSync?.();
      db.closeSync?.();
    },
  };
}

const lit = (p: string) => `'${p.replace(/\\/g, "/").replace(/'/g, "''")}'`;

/** A DuckDB table expression that reads `file` (sampled when large). */
async function source(conn: Conn, file: string): Promise<{ from: string; sampled: boolean; tables?: string[] }> {
  const ext = extname(file).toLowerCase();
  const big = statSync(file).size > SAMPLE_OVER_BYTES;
  const sample = big ? " USING SAMPLE 100000 ROWS" : "";
  if (ext === ".parquet") return { from: `read_parquet(${lit(file)})${sample}`, sampled: big };
  if (ext === ".csv" || ext === ".tsv") return { from: `read_csv_auto(${lit(file)})${sample}`, sampled: big };
  if ([".json", ".jsonl", ".ndjson"].includes(ext))
    return { from: `read_json_auto(${lit(file)})${sample}`, sampled: big };
  if (ext === ".xlsx") {
    await conn.run("INSTALL excel; LOAD excel;").catch(() => conn.run("INSTALL spatial; LOAD spatial;"));
    return { from: `read_xlsx(${lit(file)})`, sampled: false };
  }
  // SQLite: attach read-only and profile the first table; list the rest.
  await conn.run("INSTALL sqlite; LOAD sqlite;");
  await conn.run(`ATTACH ${lit(file)} AS src (TYPE sqlite, READ_ONLY)`);
  const tables = (
    await conn.runAndReadAll("SELECT table_name FROM information_schema.tables WHERE table_catalog='src'")
  )
    .getRowObjectsJson()
    .map((r) => String(r.table_name));
  return { from: tables[0] ? `src."${tables[0]}"` : "(SELECT 1 AS empty)", sampled: false, tables };
}

export interface DatasetProfile {
  name: string;
  file: string;
  rows: number;
  sampled: boolean;
  columns: Array<{
    name: string;
    type: string;
    nullPct: number | null;
    min: string | null;
    max: string | null;
    distinct: number | null;
  }>;
  sample: Record<string, unknown>[];
  tables?: string[];
}

export async function profileDataset(file: string): Promise<DatasetProfile> {
  const { conn, close } = await connect();
  try {
    const src = await source(conn, file);
    const desc = (await conn.runAndReadAll(`DESCRIBE SELECT * FROM ${src.from}`)).getRowObjectsJson();
    const summ = (await conn.runAndReadAll(`SUMMARIZE SELECT * FROM ${src.from}`)).getRowObjectsJson();
    const rows = Number(
      (await conn.runAndReadAll(`SELECT COUNT(*) AS n FROM ${src.from}`)).getRowObjectsJson()[0]?.n ?? 0,
    );
    const sample = (await conn.runAndReadAll(`SELECT * FROM ${src.from} LIMIT 5`)).getRowObjectsJson();
    const byName = new Map(summ.map((s) => [String(s.column_name), s]));
    return {
      name: basename(file, extname(file)),
      file,
      rows,
      sampled: src.sampled,
      columns: desc.map((d) => {
        const s = byName.get(String(d.column_name));
        const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
        return {
          name: String(d.column_name),
          type: String(d.column_type),
          nullPct:
            s?.null_percentage !== undefined && s.null_percentage !== null
              ? Number.parseFloat(String(s.null_percentage))
              : null,
          min: str(s?.min),
          max: str(s?.max),
          distinct: s?.approx_unique !== undefined && s.approx_unique !== null ? Number(s.approx_unique) : null,
        };
      }),
      sample,
      ...(src.tables ? { tables: src.tables } : {}),
    };
  } finally {
    close();
  }
}

export function profileMarkdown(p: DatasetProfile, relFile: string): string {
  const cell = (v: unknown) =>
    String(v ?? "")
      .replace(/\|/g, "\\|")
      .replace(/\n/g, " ")
      .slice(0, 40);
  const cols = p.columns.map((c) => c.name);
  return [
    `---\nid: dataset-${p.name}\ntype: dataset\nprovenance: ast_extracted\nsource: ${relFile}\n---`,
    `# Dataset: ${p.name}`,
    "",
    `\`${relFile}\` — ${p.rows.toLocaleString("en-US")} rows${p.sampled ? " (profiled on a 100k-row sample)" : ""}, ${p.columns.length} columns.${p.tables ? ` Tables: ${p.tables.join(", ")}.` : ""}`,
    "",
    "Query it with `dataset_query` (read-only SQL; the table is named `data`).",
    "",
    "| column | type | null % | min | max | ≈distinct |",
    "|---|---|---|---|---|---|",
    ...p.columns.map(
      (c) => `| ${c.name} | ${c.type} | ${c.nullPct ?? ""} | ${cell(c.min)} | ${cell(c.max)} | ${c.distinct ?? ""} |`,
    ),
    "",
    "## Sample rows",
    "",
    `| ${cols.join(" | ")} |`,
    `|${cols.map(() => "---").join("|")}|`,
    ...p.sample.map((r) => `| ${cols.map((c) => cell(r[c])).join(" | ")} |`),
    "",
  ].join("\n");
}

export async function writeProfile(
  repo: string,
  file: string,
  relFile: string,
): Promise<{ path: string; profile: DatasetProfile }> {
  const profile = await profileDataset(file);
  const dir = join(repo, ".team-memory", "datasets");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${profile.name}.md`);
  writeFileSync(path, profileMarkdown(profile, relFile));
  return { path, profile };
}

const WRITE =
  /\b(insert|update|delete|create|drop|alter|attach|detach|copy|export|install|load|pragma|set|call|checkpoint|vacuum|import)\b/i;

/**
 * Read-only SQL over one dataset (exposed as the table `data`). Only a single SELECT/WITH statement is accepted,
 * and results are capped.
 */
export async function datasetQuery(
  file: string,
  sql: string,
  limit = 200,
): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  const q = sql.trim().replace(/;+\s*$/, "");
  if (!/^(select|with)\b/i.test(q) || q.includes(";") || WRITE.test(q.replace(/'[^']*'/g, "''")))
    throw new Error("dataset_query accepts one read-only SELECT/WITH statement");
  const { conn, close } = await connect();
  try {
    const src = await source(conn, file);
    await conn.run(`CREATE TEMP VIEW data AS SELECT * FROM ${src.from}`);
    const rows = (await conn.runAndReadAll(`SELECT * FROM (${q}) LIMIT ${limit + 1}`)).getRowObjectsJson();
    return { rows: rows.slice(0, limit), truncated: rows.length > limit };
  } finally {
    close();
  }
}
