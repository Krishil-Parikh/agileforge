import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openControlStore } from "@agileforge/store";
import { EventLog, Outbox, readSse, sseResponse } from "../src/index.ts";

function setup(path = ":memory:") {
  const store = openControlStore(path);
  return { store, log: new EventLog(store) };
}

test("append is visible to listeners only after commit and is redacted", () => {
  const { store, log } = setup();
  const seen: number[] = [];
  log.subscribe((e) => seen.push(e.seq));
  store.tx(() => {
    log.append("p", "tl", { type: "project.paused", payload: { reason: "token=abcdefghijkl" } });
    expect(seen).toEqual([]);
  });
  expect(seen).toEqual([1]);
  expect(() =>
    store.tx(() => {
      log.append("p", "tl", { type: "project.resumed", payload: {} });
      throw new Error("rollback");
    }),
  ).toThrow();
  expect(log.after("p", 0).map((e) => e.type)).toEqual(["project.paused"]);
  const first = log.after("p", 0)[0];
  expect(first?.type === "project.paused" && first.payload.reason).toBe("token=[REDACTED]");
});

test("SSE backfills after seq then streams live events in order", async () => {
  const { store, log } = setup();
  for (let i = 0; i < 3; i++)
    store.tx(() => log.append("p", "tl", { type: "llm.stream_delta", payload: { text: `${i}` } }));
  const ac = new AbortController();
  const res = sseResponse(log, { projectId: "p", after: 1, signal: ac.signal });
  const it = readSse(res.body!);
  store.tx(() => log.append("p", "tl", { type: "llm.stream_delta", payload: { text: "live" } }));
  store.tx(() => log.append("other", "tl", { type: "llm.stream_delta", payload: { text: "x" } }));
  const got: number[] = [];
  for await (const ev of it) {
    got.push(ev.seq);
    if (got.length === 3) break;
  }
  ac.abort();
  expect(got).toEqual([2, 3, 4]);
});

test("outbox runs side effects once, only after commit, and survives a crash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "af-outbox-"));
  const path = join(dir, "control.sqlite");
  const a = openControlStore(path);
  const ob = new Outbox(a);
  const calls: string[] = [];
  ob.handle("notify", async (p) => {
    calls.push((p as { msg: string }).msg);
  });
  ob.start();
  a.tx(() => {
    expect(ob.enqueue("notify", "k1", { msg: "one" })).toBe(true);
    expect(ob.enqueue("notify", "k1", { msg: "dup" })).toBe(false);
  });
  expect(() =>
    a.tx(() => {
      ob.enqueue("notify", "k2", { msg: "rolled-back" });
      throw new Error("x");
    }),
  ).toThrow();
  await ob.idle();
  expect(calls).toEqual(["one"]);

  // Simulate a crash mid-effect: row left in_flight, process gone.
  a.tx(() => ob.enqueue("git_merge", "m1", { t: "T-1" }));
  a.run("UPDATE outbox SET status='in_flight' WHERE dedupe_key='m1'");
  await ob.drain();
  a.close();

  const b = openControlStore(path);
  const ob2 = new Outbox(b);
  const merges: string[] = [];
  ob2.handle("git_merge", async (p) => {
    merges.push((p as { t: string }).t);
  });
  ob2.start();
  await ob2.idle();
  expect(merges).toEqual(["T-1"]);
  expect(ob2.rows("done").length).toBe(2);
});

test("failures back off and dead-letter after maxAttempts", async () => {
  const { store } = setup();
  let t = 0;
  const ob = new Outbox(store, () => t);
  let n = 0;
  ob.handle(
    "notify",
    async () => {
      n++;
      throw new Error("nope");
    },
    { retry: [0, 0], maxAttempts: 3 },
  );
  ob.start();
  store.tx(() => ob.enqueue("notify", "x", {}));
  for (let i = 0; i < 5; i++) {
    t += 10;
    await ob.idle();
    await Bun.sleep(10);
  }
  expect(n).toBe(3);
  expect(ob.rows("dead").length).toBe(1);
});
