// Live run: `virtualpod tail` went silent after the daemon restarted on a new port with a new token.
import { expect, test } from "bun:test";
import { DaemonClient } from "../src/client.ts";
import { frame } from "../src/sse.ts";
import type { AnyEvent } from "../src/types.ts";

const ev = (seq: number) =>
  ({ seq, ts: Date.now(), type: "project.resumed", projectId: "p", payload: {} }) as unknown as AnyEvent;
const serve = (events: AnyEvent[]) =>
  Bun.serve({
    port: 0,
    fetch: () => new Response(events.map(frame).join(""), { headers: { "content-type": "text/event-stream" } }),
  });

test("follow moves to the restarted daemon's new endpoint and resumes after the last seq", async () => {
  const a = serve([ev(1)]);
  const b = serve([ev(1), ev(2)]);
  const epB = { url: `http://127.0.0.1:${b.port}`, token: "new" };
  const client = new DaemonClient({ url: `http://127.0.0.1:${a.port}`, token: "old" }, async () => epB);
  a.stop(true); // the old daemon is gone after its first answer
  const seen: number[] = [];
  const ac = new AbortController();
  await client.follow(
    "p",
    0,
    (e) => {
      seen.push(e.seq);
      if (e.seq === 2) ac.abort();
    },
    { signal: ac.signal },
  );
  expect(seen).toEqual([1, 2]);
  expect(client.endpoint).toEqual(epB);
  b.stop(true);
}, 15_000);
