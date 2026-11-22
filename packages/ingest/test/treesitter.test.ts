import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph } from "@agileforge/memory";
import { extractGraph } from "../src/treesitter.ts";

test("tree-sitter fallback builds files, definitions, calls, imports and inheritance", async () => {
  const root = mkdtempSync(join(tmpdir(), "af-ts-"));
  mkdirSync(join(root, "src"));
  writeFileSync(
    join(root, "src", "db.ts"),
    "export class Pool {}\nexport class PgPool extends Pool {}\nexport function saveOrder(o: unknown) { return o; }\n",
  );
  writeFileSync(
    join(root, "src", "orders.ts"),
    "import { saveOrder } from './db';\nexport function createOrder() { return saveOrder({}); }\n",
  );
  writeFileSync(join(root, "app.py"), "def handler():\n    return helper()\n\ndef helper():\n    return 1\n");
  const g = new CodeGraph(await extractGraph(root, ["src/db.ts", "src/orders.ts", "app.py", "README.md"]));
  expect(g.size.files).toBe(3);
  const create = g.find("createOrder")[0]!;
  expect(create.kind).toBe("function");
  expect(g.neighbours(create.id).some((n) => n.via === "calls" && n.node.label === "saveOrder")).toBe(true);
  expect(g.json.links.some((e) => e.relation === "imports" && e.target === "file:src/db.ts")).toBe(true);
  expect(g.json.links.some((e) => e.relation === "inherits")).toBe(true);
  expect(g.path(g.find("handler")[0]!.id, g.find("helper")[0]!.id)).not.toBeNull();
}, 60_000);
