import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectHub, projectState } from "../src/index.ts";

test("hub creates, lists and reopens projects; state snapshot is consistent", () => {
  const home = mkdtempSync(join(tmpdir(), "af-hub-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "todo",
    problemStatement: "a todo cli",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  expect(hub.ids()).toEqual([rt.id]);
  const s = projectState(rt);
  expect(s.project.badge).toBe("SETUP");
  expect(s.lastSeq).toBe(1);
  hub.closeAll();
  const hub2 = new ProjectHub(home);
  expect(hub2.get(rt.id).project.name).toBe("todo");
  expect(hub2.get(rt.id).log.after(rt.id, 0)[0]?.type).toBe("project.created");
  hub2.closeAll();
});
