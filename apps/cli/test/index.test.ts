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

test("plain lines say what happened for the run's frequent events, never a bare type name", () => {
  const base = { seq: 1, ts: 0, projectId: "p", timelineId: "t", agentId: "dev-01", taskId: null } as const;
  const line = (type: string, payload: Record<string, unknown>) =>
    plainLine({ ...base, type, payload } as unknown as AnyEvent, { plain: true });
  expect(line("project.phase_changed", { from: "kickoff", to: "docs_draft" })).toContain("phase kickoff to docs_draft");
  expect(
    line("llm.usage", {
      model: "gemini-3.8-flash",
      purpose: "critique",
      inputTokens: 451,
      outputTokens: 245,
      costUsd: 0.0029,
    }),
  ).toContain("gemini-3.8-flash critique in 451 out 245");
  expect(line("meeting.decision", { question: "frontend", decision: "Vanilla JS" })).toContain(
    "decided frontend: Vanilla JS",
  );
  expect(line("supervisor.alert", { detector: "loop", severity: "critical", message: "read 3×" })).toContain(
    "ALERT loop: read 3×",
  );
  expect(line("qa.test_result", { status: "passed", testId: "x" })).toBeNull();
  expect(line("something.new", { a: 1 })).toContain('{"a":1}');
});
