// P12-05: the shared command catalog covers every command DESIGN §5.2 lists (parsed from the doc itself),
// tokenizes quoted arguments, and matches the longest name.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND_SPECS, commandSpec, matchCommand, tokenizeCommand } from "../src/index.ts";

/** Commands the CLI keeps hand-written; the TUI gets them from the catalog too. */
const designCommands = (): string[] => {
  const md = readFileSync(join(import.meta.dir, "..", "..", "..", "docs", "design.md"), "utf8");
  const block = /### 5\.2 Commands[\s\S]*?```text\n([\s\S]*?)```/.exec(md)![1]!;
  return (
    [...block.matchAll(/\/([a-z]+(?: [a-z]+)?)/g)]
      .map((m) => m[1]!)
      // "/agent message <id>" → "agent message"; single words stay; drop placeholder-only second words.
      .map((n) => (n.split(" ")[1] && /^(prd|ta|design)$/.test(n.split(" ")[1]!) ? n.split(" ")[0]! : n))
  );
};

test("every DESIGN §5.2 command exists in the catalog", () => {
  const wanted = [...new Set(designCommands())];
  expect(wanted.length).toBeGreaterThanOrEqual(30);
  const missing = wanted.filter((w) => !commandSpec(w));
  expect(missing).toEqual([]);
});

test("tokenize + longest match", () => {
  expect(tokenizeCommand('agent message dev-01 "check enum casing"')).toEqual([
    "agent",
    "message",
    "dev-01",
    "check enum casing",
  ]);
  const m = matchCommand(["agent", "mode", "dev-01", "debugging"])!;
  expect([m.spec.name, m.args]).toEqual(["agent mode", ["dev-01", "debugging"]]);
  expect(matchCommand(["nope"])).toBeUndefined();
  expect(new Set(COMMAND_SPECS.map((c) => c.name)).size).toBe(COMMAND_SPECS.length); // no duplicates
});

test("commands validate their arguments before calling the daemon", async () => {
  const calls: string[] = [];
  const client = {
    post: async (p: string) => (calls.push(p), {}),
    get: async (p: string) => (calls.push(p), {}),
  } as never;
  await expect(commandSpec("reassign")!.run!(client, "prj", ["T-1"])).rejects.toThrow(
    "usage: /reassign <task> <agent>",
  );
  await expect(commandSpec("budget set")!.run!(client, "prj", ["moon", "5"])).rejects.toThrow("scope must be");
  expect((await commandSpec("budget set")!.run!(client, "prj", ["sprint", "$12"])).message).toBe("sprint budget → $12");
  await commandSpec("docs approve")!.run!(client, "prj", []);
  expect(calls).toEqual([
    "/projects/prj/budget",
    "/projects/prj/documents/PRD/review",
    "/projects/prj/documents/TA/review",
    "/projects/prj/documents/DESIGN/review",
  ]);
});
