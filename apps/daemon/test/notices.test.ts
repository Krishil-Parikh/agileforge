// P10-10: integrator / scheduler notices are steered into the addressed agent's session; nothing else is.
import { expect, test } from "bun:test";
import type { AnyEvent } from "@agileforge/events";
import { deliverNotices, noticeText } from "../src/notices.ts";

const ev = (payload: Record<string, unknown>, agentId = "dev-01") =>
  ({ type: "agent.message", agentId, projectId: "p1", seq: 1, ts: 1, timelineId: "t", payload }) as unknown as AnyEvent;

test("only system notices addressed to the agent are delivered", async () => {
  const moved = ev({ from: "integrator", to: "dev-01", kind: "integrated_moved", body: "integrated moved to abc1234" });
  expect(noticeText(moved)).toEqual({
    agentId: "dev-01",
    text: "[integrator integrated_moved] integrated moved to abc1234",
  });
  expect(
    noticeText(ev({ from: "scheduler", to: "dev-01", kind: "lease_request", body: "T-2 wants src/**" })),
  ).toBeTruthy();
  // agent / SME messages go through the router already: never echoed
  expect(noticeText(ev({ from: "dev-02", to: "dev-01", body: "hi" }))).toBeNull();
  expect(noticeText(ev({ from: "you", to: "dev-01", body: "steer" }))).toBeNull();
  expect(noticeText(ev({ from: "integrator", to: "dev-02", body: "x" }))).toBeNull(); // not addressed to this agent

  const steered: unknown[] = [];
  let listener: ((e: AnyEvent) => void) | undefined;
  const off = deliverNotices(
    (fn) => {
      listener = fn;
      return () => {
        listener = undefined;
      };
    },
    { steer: async (...a) => (steered.push(a), true) },
  );
  listener!(moved);
  listener!(ev({ from: "dev-02", to: "dev-01", body: "hi" }));
  expect(steered).toEqual([["p1", "dev-01", "[integrator integrated_moved] integrated moved to abc1234", false]]);
  off();
  expect(listener).toBeUndefined();
});
