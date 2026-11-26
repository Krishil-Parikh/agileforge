// Contract checkers (plan P10-05; TA §16.4): every kind has a machine check that runs on a worktree.
// A spec may pin its executable with a `check-command:` line (schemathesis-style request/response tests, a
// consumer compile, an integration run); without one, each checker falls back to its structural rule and
// says `structural` in the detail — honest degraded verification, never a silent pass.
import { Database } from "bun:sqlite";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { globCovers } from "@agileforge/shared";
import type { ContractKind } from "@agileforge/store";

export interface CheckResult {
  ok: boolean;
  detail: string;
}

export interface CheckInput {
  root: string;
  kind: ContractKind;
  spec: string;
  /** changed files for file_scope checks. */
  files?: string[];
}

const checkCommand = (spec: string): string | null => /^\s*check-command:\s*(.+)$/im.exec(spec)?.[1]?.trim() ?? null;

function shellArgv(command: string): string[] {
  if (process.platform === "win32") {
    const bash = Bun.which("bash");
    return bash ? [bash, "-lc", command] : ["cmd.exe", "/d", "/s", "/c", command];
  }
  return ["/bin/sh", "-c", command];
}

async function runShell(root: string, command: string): Promise<CheckResult> {
  const p = Bun.spawn(shellArgv(command), { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  return { ok: code === 0, detail: `check-command exit ${code}: ${(err || out).slice(-300)}` };
}

// — api_contract: OpenAPI fragment; structural = every path has ≥1 method; command = the pinned test run.
function checkApiStructural(root: string, spec: string): CheckResult {
  const paths: string[] = [];
  let inPaths = false;
  for (const line of spec.split("\n")) {
    if (/^\s*paths:\s*$/.test(line)) {
      inPaths = true;
      continue;
    }
    if (inPaths) {
      if (line.trim() && !/^\s/.test(line)) break;
      const m = /^\s{2}(\/[^:\s]+):/.exec(line);
      if (m) {
        paths.push(m[1]!);
        const body = spec.slice(spec.indexOf(m[1]!));
        if (!/\b(get|post|put|patch|delete)\s*:/.test(body.slice(0, 400)))
          return { ok: false, detail: `path ${m[1]} declares no methods` };
      }
    }
  }
  void root;
  return paths.length
    ? { ok: true, detail: `structural: ${paths.length} paths, all with methods` }
    : { ok: false, detail: "structural: no paths: section in the OpenAPI fragment" };
}

// — db_schema: apply the DDL to a temp SQLite db, compare the resulting tables/columns against `-- expects` lines.
function checkDbSchema(spec: string): CheckResult {
  const ddl = (spec.match(/```sql\n([\s\S]*?)```/)?.[1] ?? spec).trim();
  if (!/\bCREATE\s+TABLE\b/i.test(ddl)) return { ok: false, detail: "no CREATE TABLE statements in the spec" };
  const expects = [...spec.matchAll(/--\s*expects\s+(\w+)\.(\w+)/gi)].map((m): [string, string] => [
    m[1]!.toLowerCase(),
    m[2]!.toLowerCase(),
  ]);
  try {
    const db = new Database(":memory:");
    db.exec(ddl);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(
      (r) => r.name.toLowerCase(),
    );
    if (!tables.length) return { ok: false, detail: "DDL created no tables" };
    for (const [table, column] of expects) {
      if (!tables.includes(table)) return { ok: false, detail: `expected table ${table} missing` };
      const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) =>
        c.name.toLowerCase(),
      );
      if (!cols.includes(column)) return { ok: false, detail: `expected column ${table}.${column} missing` };
    }
    return {
      ok: true,
      detail: `applied clean: ${tables.length} tables${expects.length ? `, ${expects.length} expectations met` : " (no -- expects lines)"} `,
    };
  } catch (e) {
    return { ok: false, detail: `DDL failed to apply: ${String(e).slice(0, 200)}` };
  }
}

// — type_def: write the .d.ts + a consumer that names the declared symbols, compile with tsc (or pinned command).
function typeDefSymbols(spec: string): string[] {
  const body = spec.match(/```(?:ts|typescript|d\.ts)?\n([\s\S]*?)```/)?.[1] ?? spec;
  return [
    ...body.matchAll(/(?:export\s+)?(?:declare\s+)?(?:type|interface|const|function|class)\s+([A-Za-z_$][\w$]*)/g),
  ].map((m) => m[1]!);
}

async function checkTypeDef(root: string, spec: string): Promise<CheckResult> {
  const symbols = typeDefSymbols(spec);
  if (!symbols.length) return { ok: false, detail: "no declared types found in the spec" };
  const dir = mkdtempSync(join(tmpdir(), "af-ctr-"));
  const body = spec.match(/```(?:ts|typescript|d\.ts)?\n([\s\S]*?)```/)?.[1] ?? spec;
  writeFileSync(join(dir, "contract.d.ts"), body, "utf8");
  // A consumer that imports every declared symbol: tsc passing proves the .d.ts compiles and the names exist
  // (the executable consumer for the pair is pinned via check-command).
  writeFileSync(join(dir, "consumer.ts"), `import { ${symbols.join(", ")} } from "./contract";\nvoid 0;\n`, "utf8");
  const tsc = Bun.spawn(["bun", "x", "tsc", "--noEmit", "--strict", "contract.d.ts", "consumer.ts"], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const code = await tsc.exited;
  if (code === 0) return { ok: true, detail: `consumer compiles against ${symbols.length} declared symbols` };
  const err = await new Response(tsc.stderr).text();
  void root;
  return { ok: false, detail: `consumer does not compile: ${err.slice(0, 300)}` };
}

// — event_schema: minimal JSON-Schema subset (type, required, properties, enum) against sample events.
export function validateJsonSchema(schema: Record<string, unknown>, value: unknown): string | null {
  const t = schema.type as string | undefined;
  if (t === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return "not an object";
    const v = value as Record<string, unknown>;
    for (const req of (schema.required as string[] | undefined) ?? [])
      if (!(req in v)) return `missing required ${req}`;
    for (const [k, sub] of Object.entries((schema.properties as Record<string, object>) ?? {}))
      if (k in v) {
        const bad = validateJsonSchema(sub as Record<string, unknown>, v[k]);
        if (bad) return `${k}: ${bad}`;
      }
  } else if (t === "string" && typeof value !== "string") return "not a string";
  else if (t === "number" && typeof value !== "number") return "not a number";
  else if (t === "array" && !Array.isArray(value)) return "not an array";
  if (Array.isArray(schema.enum) && !schema.enum.includes(value as never)) return `not in enum`;
  return null;
}

function checkEventSchema(spec: string, events: unknown[]): CheckResult {
  let schema: Record<string, unknown>;
  try {
    schema = JSON.parse(spec.match(/```json\n([\s\S]*?)```/)?.[1] ?? spec) as Record<string, unknown>;
  } catch (e) {
    return { ok: false, detail: `schema not valid JSON: ${String(e).slice(0, 120)}` };
  }
  for (const ev of events) {
    const bad = validateJsonSchema(schema, ev);
    if (bad) return { ok: false, detail: `sample event rejected: ${bad}` };
  }
  return { ok: true, detail: `structural: ${events.length} samples validate` };
}

// — file_scope: every changed file must fall inside one of the agreed globs.
function checkFileScope(spec: string, files: string[]): CheckResult {
  const globs = [...spec.matchAll(/-?\s*["']?([\w./-]+\*{1,2}[\w./*]*)["']?/g)]
    .map((m) => m[1]!)
    .filter((g) => g.includes("*"));
  if (!globs.length) return { ok: false, detail: "no glob patterns in the file_scope spec" };
  const offenders = files.filter(
    (f) => !globs.some((g) => globCovers(g, f) || globCovers(g, `${f.split("/").slice(0, -1).join("/")}/**`)),
  );
  return offenders.length
    ? { ok: false, detail: `${offenders.length} files outside scope: ${offenders.slice(0, 4).join(", ")}` }
    : { ok: true, detail: `${files.length} files within ${globs.length} scope globs` };
}

export async function runContractCheck(input: CheckInput, events: unknown[] = []): Promise<CheckResult> {
  const cmd = checkCommand(input.spec);
  if (cmd) return runShell(input.root, cmd);
  switch (input.kind) {
    case "api_contract":
      return checkApiStructural(input.root, input.spec);
    case "db_schema":
      return checkDbSchema(input.spec);
    case "type_def":
      return checkTypeDef(input.root, input.spec);
    case "event_schema":
      return checkEventSchema(input.spec, events.length ? events : extractSampleEvents(input.spec));
    case "file_scope":
      return checkFileScope(input.spec, input.files ?? []);
  }
}

function extractSampleEvents(spec: string): unknown[] {
  const out: unknown[] = [];
  for (const m of spec.matchAll(/```json\n([\s\S]*?)```/g)) {
    try {
      out.push(JSON.parse(m[1]!) as unknown);
    } catch {
      /* ignore non-JSON blocks */
    }
  }
  return out.slice(1); // the first json block is the schema itself by convention
}
