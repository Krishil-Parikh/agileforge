import { expect, test } from "bun:test";
import type { AnyEvent } from "@agileforge/events";
import { flag, plainLine } from "../src/commands/project.ts";

test("flag parsing and plain event lines", () => {
  expect(flag(["--name", "x", "--dir", "."], "dir")).toBe(".");
  const ev = {
    seq: 1,
    ts: 0,
    projectId: "p",
    timelineId: "t",
    type: "file.changed",
    agentId: "dev-01",
    taskId: "T-1",
    payload: { path: "a.ts", diff: "", added: 2, removed: 1 },
  } as AnyEvent;
  expect(plainLine(ev)).toContain("edit a.ts");
  expect(plainLine({ ...ev, type: "agent.text_delta", payload: { text: "x" } } as AnyEvent)).toBeNull();
});
