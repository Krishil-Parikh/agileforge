// P12-11: `tail --plain` has no ANSI escapes and no pictographic glyphs, only words.
import { expect, test } from "bun:test";
import type { AnyEvent } from "@agileforge/events";
import { plainLine } from "../src/commands/project.ts";

const ev = (type: string, payload: object, taskId: string | null = "T-1") =>
  ({ type, payload, ts: 0, seq: 1, projectId: "p", timelineId: "t", agentId: "dev-01", taskId }) as unknown as AnyEvent;

test("plain lines: words instead of glyphs, no colour", () => {
  const evs = [
    ev("tool.started", { tool: "shell", argsSummary: "bun test" }),
    ev("tool.completed", { tool: "shell", ok: false, summary: "1 failed", durationMs: 9 }),
    ev("tool.denied", { tool: "write", reason: "lease" }),
    ev("task.stage_changed", { from: "working", to: "review" }),
    ev("approval.requested", { title: "install docker" }),
    ev("file.changed", { path: "a.ts", added: 2, removed: 1 }),
  ];
  const lines = evs.map((e) => plainLine(e, { plain: true })!);
  for (const l of lines) {
    expect(l).not.toMatch(/\x1b\[/);
    expect(l).not.toMatch(/[◐✓✕⊘→⚑−]/);
  }
  expect(lines[1]).toContain("FAILED");
  expect(lines[2]).toContain("DENIED");
  expect(lines[3]).toContain("working to review");
  expect(lines[4]).toContain("APPROVAL install docker");
  expect(plainLine(ev("agent.text_delta", { text: "x" }), { plain: true })).toBeNull();
});

test("new: --doc / --dataset are repeatable and accept comma lists", async () => {
  const { flags } = await import("../src/commands/project.ts");
  expect(flags(["--doc", "a.md", "--dataset", "x.csv,y.jsonl", "--doc", "b.md"], "doc")).toEqual(["a.md", "b.md"]);
  expect(flags(["--dataset", "x.csv, y.jsonl"], "dataset")).toEqual(["x.csv", "y.jsonl"]);
  expect(flags(["--doc"], "doc")).toEqual([]);
});
