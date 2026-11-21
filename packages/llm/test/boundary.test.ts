// Second guard for the one-LLM-folder rule (TA §6.4): no provider SDK imports or provider hostnames
// anywhere outside packages/llm and vendor/pi.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..", "..", "..");
const SCAN = ["apps", "packages", "scripts", "evals"];
const ALLOWED = [/^packages[\\/]llm[\\/]/, /^vendor[\\/]pi[\\/]/];
const FORBIDDEN = [
  /from\s+["'](@google\/genai|ollama|openai|@anthropic-ai\/sdk|@huggingface\/transformers|@earendil-works\/pi-ai)["'/]/,
  /generativelanguage\.googleapis\.com/,
  /api\.openai\.com|api\.anthropic\.com/,
  /\/api\/(chat|generate|embed)\b/,
  /:11434/,
];

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(ts|tsx|js|mjs)$/.test(name)) yield p;
  }
}

test("no model-provider calls outside packages/llm", () => {
  const offenders: string[] = [];
  for (const top of SCAN) {
    for (const f of files(join(ROOT, top))) {
      const rel = relative(ROOT, f);
      if (ALLOWED.some((re) => re.test(rel))) continue;
      if (rel.replace(/\\/g, "/") === "scripts/dev-prereqs.ts") continue; // env probe only, documented exception
      const text = readFileSync(f, "utf8");
      for (const re of FORBIDDEN) if (re.test(text)) offenders.push(`${rel}: ${re}`);
    }
  }
  expect(offenders).toEqual([]);
});
