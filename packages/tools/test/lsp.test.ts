// P10-12: the adapted oh-my-pi LSP client + tools against a real stdio server process (fixtures/fake-lsp.ts).
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NoneSandbox } from "@agileforge/sandbox";
import {
  builtinTools,
  diagnosticIdentity,
  invoke,
  LspManager,
  newDiagnosticsGate,
  setLspManager,
  type ToolContext,
} from "../src/index.ts";
import { encodeMessageFrame, MessageFramer } from "../src/lsp/framing.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-lsp.ts");
const roots: string[] = [];
const managers: LspManager[] = [];

function workspace(withServer = true): ToolContext {
  const root = mkdtempSync(join(tmpdir(), "af-lsp-"));
  roots.push(root);
  if (withServer) {
    const m = new LspManager(
      root,
      [{ name: "fake", command: process.execPath, args: [FAKE], fileTypes: [".ts"], settings: { fake: { on: true } } }],
      (c) => c,
    );
    managers.push(m);
    setLspManager(root, m);
  }
  return {
    root,
    sandbox: new NoneSandbox({ writable: [root], denyRead: [], network: "none" }),
    agentId: "dev-01",
    taskId: "T-1",
    spillDir: join(root, ".spill"),
    seenTags: new Map(),
  };
}

afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.shutdown()));
  for (const r of roots.splice(0)) setLspManager(r, null);
});

const tools = builtinTools();
const run = (name: string, args: unknown, c: ToolContext) => invoke(tools.get(name)!, args, c);
const git = (c: ToolContext, args: string[]) => {
  const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: c.root });
  return { code: p.exitCode ?? 1, out: p.stdout.toString() };
};

test("framing (ported from oh-my-pi): split frames, resync on junk headers", () => {
  const a = encodeMessageFrame({ jsonrpc: "2.0", id: 1, result: "héllo" });
  const b = encodeMessageFrame({ jsonrpc: "2.0", method: "x" });
  const f = new MessageFramer(Buffer.alloc(0));
  const junk: string[] = [];
  f.push(Buffer.from("noise: 1\r\n\r\n"));
  f.push(a.subarray(0, 7));
  expect([...f.drain((h) => junk.push(h))]).toEqual([]);
  f.push(Buffer.concat([a.subarray(7), b]));
  const got = [...f.drain((h) => junk.push(h))].map((t) => JSON.parse(t));
  expect(got).toEqual([
    { jsonrpc: "2.0", id: 1, result: "héllo" },
    { jsonrpc: "2.0", method: "x" },
  ]);
  expect(junk).toEqual(["noise: 1"]);
});

test("diagnostics, definition, references over a real server; server requests are answered", async () => {
  const c = workspace();
  writeFileSync(join(c.root, "a.ts"), "export const total = 1;\nconst x = total + BAD;\n");
  const d = await run("lsp_diagnostics", { path: "a.ts" }, c);
  expect(d.content).toBe("a.ts:2:19 [error] [fake] bad token");
  const def = await run("lsp_definition", { path: "a.ts", line: 2, column: 12 }, c);
  expect(def.content).toBe("a.ts:1:14");
  const refs = await run("lsp_references", { path: "a.ts", line: 1, column: 14 }, c);
  expect(refs.content).toBe("2 reference(s):\na.ts:1:14\na.ts:2:11");
  // edit on disk → next call re-syncs with didChange (fresh diagnostics, not the stale ones)
  writeFileSync(join(c.root, "a.ts"), "export const total = 1;\n");
  expect((await run("lsp_diagnostics", { path: "a.ts" }, c)).content).toBe("a.ts: no diagnostics");
});

test("lsp_rename edits every use; the write gate can refuse it before anything changes", async () => {
  const c = workspace();
  writeFileSync(join(c.root, "a.ts"), "export const total = 1;\n");
  writeFileSync(join(c.root, "b.ts"), 'import { total } from "./a";\nconsole.log(total);\n');
  await run("lsp_diagnostics", { path: "b.ts" }, c); // open b.ts too
  const denied = await run(
    "lsp_rename",
    { path: "a.ts", line: 1, column: 14, new_name: "sum" },
    { ...c, checkWrite: (p) => (p.endsWith("b.ts") ? "leased by T-2" : undefined) },
  );
  expect(denied.isError).toBe(true);
  expect(readFileSync(join(c.root, "a.ts"), "utf8")).toContain("total");
  const r = await run("lsp_rename", { path: "a.ts", line: 1, column: 14, new_name: "sum" }, c);
  expect(r.isError).toBeFalsy();
  expect(readFileSync(join(c.root, "a.ts"), "utf8")).toBe("export const sum = 1;\n");
  expect(readFileSync(join(c.root, "b.ts"), "utf8")).toBe('import { sum } from "./a";\nconsole.log(sum);\n');
});

test("lsp_move_file rewrites imports via willRenameFiles, then moves", async () => {
  const c = workspace();
  writeFileSync(join(c.root, "util.ts"), "export const u = 1;\n");
  writeFileSync(join(c.root, "main.ts"), 'import { u } from "./util";\n');
  await run("lsp_diagnostics", { path: "main.ts" }, c);
  const r = await run("lsp_move_file", { from: "util.ts", to: "helpers.ts" }, c);
  expect(r.content).toContain("moved util.ts → helpers.ts");
  expect(existsSync(join(c.root, "util.ts"))).toBe(false);
  expect(readFileSync(join(c.root, "helpers.ts"), "utf8")).toBe("export const u = 1;\n");
  expect(readFileSync(join(c.root, "main.ts"), "utf8")).toBe('import { u } from "./helpers";\n');
});

test("no server → no_lsp:<lang> degraded answer, never an error", async () => {
  const c = workspace(false);
  setLspManager(c.root, new LspManager(c.root, [], () => null));
  writeFileSync(join(c.root, "x.py"), "print(1)\n");
  const r = await run("lsp_diagnostics", { path: "x.py" }, c);
  expect(r.isError).toBeFalsy();
  expect(r.content).toStartWith("no_lsp:python");
});

test("commit gate: new errors refuse the commit; errors already in HEAD do not", async () => {
  const c = workspace();
  git(c, ["init", "-q"]);
  writeFileSync(join(c.root, "a.ts"), "const old = BAD;\n");
  git(c, ["add", "-A"]);
  git(c, ["commit", "-q", "-m", "base"]);
  // pre-existing error, new clean line → allowed
  writeFileSync(join(c.root, "a.ts"), "const old = BAD;\nconst ok = 1;\n");
  git(c, ["add", "-A"]);
  expect(await newDiagnosticsGate(c.root, (a) => git(c, a))).toMatchObject({ ok: true, newErrors: [] });
  // a new error line → refused, reported relative to the workspace
  writeFileSync(join(c.root, "a.ts"), "const old = BAD;\nconst nope = BAD + 1;\n");
  writeFileSync(join(c.root, "fresh.ts"), "BAD\n");
  const r = await run("git_commit", { summary: "add things" }, c);
  expect(r.isError).toBe(true);
  expect(r.content).toContain("commit refused: 2 new error diagnostic(s)");
  expect(r.content).toContain("a.ts:2:14 [error] [fake] bad token");
  expect(r.content).toContain("fresh.ts:1:1 [error] [fake] bad token");
  // fixed → commits
  writeFileSync(join(c.root, "a.ts"), "const old = BAD;\nconst nope = 1;\n");
  writeFileSync(join(c.root, "fresh.ts"), "export {};\n");
  expect((await run("git_commit", { summary: "add things" }, c)).content).toStartWith("committed ");
}, 60_000);

test("diagnosticIdentity (oh-my-pi ledger) ignores the location prefix", () => {
  expect(diagnosticIdentity("a.ts:2:14 [error] [fake] bad token")).toBe(
    diagnosticIdentity("a.ts:9:1 [error] [fake] bad token"),
  );
});
