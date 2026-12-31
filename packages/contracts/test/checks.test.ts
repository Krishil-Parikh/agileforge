// Contract checkers (P10-05): each kind's structural rule + pinned check-command override.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runContractCheck, validateJsonSchema } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "af-ctr-root-"));

test("api_contract structural: paths need methods", async () => {
  const good = "openapi: 3.0.0\npaths:\n  /orders:\n    post: {}\n  /orders/{id}:\n    get: {}";
  const bad = "openapi: 3.0.0\ninfo: {}";
  expect(await runContractCheck({ root, kind: "api_contract", spec: good })).toMatchObject({ ok: true });
  expect((await runContractCheck({ root, kind: "api_contract", spec: bad })).ok).toBe(false);
});

test("db_schema applies DDL and honours -- expects", async () => {
  const spec =
    "```sql\nCREATE TABLE orders (id TEXT PRIMARY KEY, total INTEGER);\n```\n-- expects orders.id\n-- expects orders.total";
  expect(await runContractCheck({ root, kind: "db_schema", spec })).toMatchObject({ ok: true });
  const missing = await runContractCheck({
    root,
    kind: "db_schema",
    spec: spec.replace("-- expects orders.total", "-- expects orders.tax"),
  });
  expect([missing.ok, missing.detail]).toEqual([false, expect.stringContaining("column orders.tax missing")]);
  const broken = await runContractCheck({ root, kind: "db_schema", spec: "```sql\nCREATE TABL x (\n```" });
  expect(broken.ok).toBe(false);
});

test("type_def compiles a consumer against declared symbols (skips if tsc unavailable)", async () => {
  const spec = "```ts\nexport interface Order { id: string }\nexport type Money = number;\n```";
  const r = await runContractCheck({ root, kind: "type_def", spec });
  if (r.detail.includes("tsc") || r.detail.includes("not found")) return; // runner without bun x tsc
  expect(r.ok).toBe(true);
  expect(r.detail).toContain("2 declared symbols");
  const empty = await runContractCheck({ root, kind: "type_def", spec: "nothing here" });
  expect(empty.ok).toBe(false);
}, 30_000); // starts a real compiler, slow when the suites run side by side

test("event_schema validates samples against the JSON block schema", async () => {
  const spec =
    '```json\n{"type":"object","required":["id"],"properties":{"id":{"type":"string"}}}\n```\n```json\n{"id":"a"}\n```\n```json\n{"id":3}\n```';
  const r = await runContractCheck({ root, kind: "event_schema", spec });
  expect(r.ok).toBe(false); // second sample has a numeric id
  expect(r.detail).toContain("id: not a string");
  const good = await runContractCheck({ root, kind: "event_schema", spec: spec.replace('{"id":3}', '{"id":"b"}') });
  expect(good.ok).toBe(true);
});

test("validateJsonSchema primitives and enums", () => {
  expect(validateJsonSchema({ type: "string" }, "x")).toBeNull();
  expect(validateJsonSchema({ type: "number" }, "x")).toBe("not a number");
  expect(validateJsonSchema({ enum: ["a", "b"] }, "c")).toBe("not in enum");
  expect(
    validateJsonSchema({ type: "object", required: ["a"], properties: { a: { type: "number" } } }, { a: 1 }),
  ).toBeNull();
});

test("file_scope keeps changed files inside the agreed globs", async () => {
  const spec = 'scope:\n- "api/src/orders/**"\n- "api/test/orders/**"';
  expect((await runContractCheck({ root, kind: "file_scope", spec, files: ["api/src/orders/x.ts"] })).ok).toBe(true);
  const out = await runContractCheck({ root, kind: "file_scope", spec, files: ["web/y.ts"] });
  expect([out.ok, out.detail]).toEqual([false, expect.stringContaining("outside scope")]);
});

test("check-command pins the executable", async () => {
  const r = await runContractCheck({
    root,
    kind: "api_contract",
    spec: "check-command: exit 0\npaths:\n  /x:\n    get: {}",
  });
  expect(r.ok).toBe(true);
  expect(r.detail).toContain("exit 0");
  const f = await runContractCheck({ root, kind: "type_def", spec: "check-command: exit 7" });
  expect([f.ok, f.detail]).toEqual([false, expect.stringContaining("exit 7")]);
});
