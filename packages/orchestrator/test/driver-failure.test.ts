// Live run: a phase that threw left the project stuck with nothing on screen. Failures are reported and retried.
import { expect, test } from "bun:test";
import { LifecycleDriver, MAX_PHASE_FAILURES } from "../src/driver.ts";

function fakeRt() {
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  return {
    events,
    rt: {
      id: "prj_x",
      project: { phase: "docs_draft", paused: false, name: "demo" },
      emit: (e: { type: string; payload: Record<string, unknown> }) => events.push(e),
      store: { get: () => null },
    },
  };
}

test("a throwing phase emits project.error, retries, then waits for the SME after MAX_PHASE_FAILURES", async () => {
  const { rt, events } = fakeRt();
  let calls = 0;
  const logs: string[] = [];
  const d = new LifecycleDriver({ retryMs: 5, log: (m) => logs.push(m) }).register({
    phase: "docs_draft" as never,
    run: async () => {
      calls++;
      throw new Error("PRD still invalid after retry: missing section: Problem");
    },
  });
  await d.advance(rt as never).catch(() => undefined);
  for (let i = 0; i < 50 && calls < MAX_PHASE_FAILURES; i++) await Bun.sleep(10);
  await Bun.sleep(30);
  expect(calls).toBe(MAX_PHASE_FAILURES);
  const errs = events.filter((e) => e.type === "project.error");
  expect(errs.map((e) => e.payload.willRetry)).toEqual([true, true, false]);
  expect(events.at(-1)!.type).toBe("project.waiting");
  expect(String(events.at(-1)!.payload.reason)).toContain("failed 3 times");
  expect(logs.length).toBe(3);
});
