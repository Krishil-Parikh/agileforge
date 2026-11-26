// §18.2 A2A ops mapping (plan P10-09): INPUT_REQUIRED / AUTH_REQUIRED surface as final states, referenceTaskIds
// travel on the wire, SubscribeToTask replays a task's state, and a dropped stream re-attaches by itself.
import { expect, test } from "bun:test";
import { sendTask, serveAgent, subscribeTask } from "../src/index.ts";

const assign = (taskId: string) =>
  ({ kind: "task_assign", from: "daemon", to: "dev-01", taskId, body: `do ${taskId}` }) as const;

test("INPUT_REQUIRED and AUTH_REQUIRED come back as final states with their data", async () => {
  const srv = serveAgent({
    agentId: "dev-01",
    role: "developer",
    description: "d",
    handle: async ({ message }) =>
      message?.taskId === "T-auth"
        ? { state: "auth_required", text: "needs curl", data: { command: "curl x" } }
        : { state: "input_required", text: "which db?", data: { stopReason: "max_turns" } },
  });
  try {
    const a = await sendTask({ url: srv.url, contextId: "c", message: assign("T-in") });
    expect(a.state).toBe("input_required");
    expect(a.text).toBe("which db?");
    expect(a.data).toEqual({ stopReason: "max_turns" });
    expect(a.taskId).not.toBe("");
    const b = await sendTask({ url: srv.url, contextId: "c", message: assign("T-auth") });
    expect(b.state).toBe("auth_required");
    expect(b.data).toEqual({ command: "curl x" });
  } finally {
    srv.stop();
  }
});

test("referenceTaskIds reach the worker; SubscribeToTask replays a finished task", async () => {
  const seen: unknown[] = [];
  const srv = serveAgent({
    agentId: "dev-01",
    role: "developer",
    description: "d",
    handle: async () => ({ state: "completed", text: "ok", data: { n: 1 } }),
  });
  const orig = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL | Request, init?: RequestInit) => {
    if (typeof init?.body === "string") seen.push(JSON.parse(init.body));
    return orig(u, init);
  }) as typeof fetch;
  try {
    let recorded = "";
    const first = await sendTask({
      url: srv.url,
      contextId: "c",
      message: assign("T-1"),
      onTaskId: (id) => {
        recorded = id;
      },
    });
    expect(recorded).toBe(first.taskId);
    await sendTask({ url: srv.url, contextId: "c", message: assign("T-1"), referenceTaskIds: [first.taskId] });
    const wire = (seen.at(-1) as { params: { message: { referenceTaskIds?: string[] } } }).params.message;
    expect(wire.referenceTaskIds).toEqual([first.taskId]);

    const before = seen.length;
    const replay = await subscribeTask({ url: srv.url, taskId: first.taskId });
    expect(replay.state).toBe("completed");
    expect(replay.text).toBe("ok");
    expect(replay.data).toEqual({ n: 1 });
    // The SDK refuses SubscribeToTask on a terminal task; the client then replays it with GetTask.
    expect(seen.slice(before).map((b) => (b as { method: string }).method)).toEqual(["SubscribeToTask", "GetTask"]);
    const missing = await subscribeTask({ url: srv.url, taskId: "nope" });
    expect(missing.state).toBe("failed"); // the SDK answers "task not found" as a JSON-RPC error
  } finally {
    globalThis.fetch = orig;
    srv.stop();
  }
});

test("a stream that drops mid-task re-attaches with SubscribeToTask and gets the final state", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const srv = serveAgent({
    agentId: "dev-01",
    role: "developer",
    description: "d",
    handle: async () => {
      await gate;
      return { state: "completed", text: "finished after reconnect" };
    },
  });
  // A proxy that cuts SendStreamingMessage after its first event (the connection "drops"), then lets the
  // worker finish; SubscribeToTask is forwarded untouched.
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const body = await req.text();
      const up = await fetch(srv.url, { method: "POST", headers: req.headers, body });
      if ((JSON.parse(body) as { method: string }).method !== "SendStreamingMessage") return up;
      const reader = up.body!.getReader();
      return new Response(
        new ReadableStream({
          async start(c) {
            let buf = "";
            const dec = new TextDecoder();
            while (!buf.includes("data: ")) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += dec.decode(value);
            }
            c.enqueue(new TextEncoder().encode(buf));
            await Bun.sleep(50); // let the client receive headers + the first event, then drop
            c.error(new Error("connection reset"));
            void reader.cancel();
            setTimeout(release, 50);
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  try {
    const out = await sendTask({ url: `http://127.0.0.1:${proxy.port}/a2a`, contextId: "c", message: assign("T-9") });
    expect(out.state).toBe("completed");
    expect(out.text).toBe("finished after reconnect");
    expect(out.resubscribed).toBeGreaterThanOrEqual(1);
  } finally {
    proxy.stop(true);
    srv.stop();
  }
});
