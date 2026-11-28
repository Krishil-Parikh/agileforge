// Projects are addressable by name as well as id (`virtualpod resume bt-live` used to answer 404).
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectHub } from "../src/index.ts";

test("hub.get / has accept a unique project name; ids always win; ambiguous names do not resolve", () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-names-")));
  const mk = (name: string) =>
    hub.create({ name, problemStatement: "x", sourceType: "greenfield", sourceUri: null, workspaceMode: "isolated" });
  const a = mk("bt-live");
  mk("twin");
  mk("twin");
  expect(hub.get("bt-live").id).toBe(a.id);
  expect(hub.get(a.id).id).toBe(a.id);
  expect(hub.has("bt-live")).toBe(true);
  expect(hub.has("twin")).toBe(false);
  expect(() => hub.get("nope")).toThrow();
});
