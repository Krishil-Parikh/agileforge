import { expect, test } from "bun:test";
import { fetchAgentCard, sendTask, serveAgent } from "../src/index.ts";

test("A2A round trip: card, streamed progress, final artifact with data", async () => {
  const progress: string[] = [];
  const srv = serveAgent({
    agentId: "dev-01",
    role: "developer",
    description: "test dev",
    token: "tok",
    handle: async ({ message, progress: p }) => {
      p("working on it");
      return { state: "completed", text: `done ${message?.taskId}`, data: { headSha: "abc123" } };
    },
  });
  try {
    const card = await fetchAgentCard(srv.url);
    expect(card.name).toBe("dev-01");
    const out = await sendTask({
      url: srv.url,
      token: "tok",
      contextId: "sprint-1",
      message: { kind: "task_assign", from: "daemon", to: "dev-01", taskId: "T-1", body: "implement T-1" },
      onProgress: (t) => progress.push(t),
    });
    expect(out.state).toBe("completed");
    expect(out.text).toBe("done T-1");
    expect(out.data).toEqual({ headSha: "abc123" });
    expect(progress).toContain("working on it");
    const denied = await fetch(srv.url, { method: "POST", body: "{}" });
    expect(denied.status).toBe(401);
  } finally {
    srv.stop();
  }
});
