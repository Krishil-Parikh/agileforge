// MergeQueue (P9-05): FIFO, single claim, reopen-to-back, positions, drop.
import { expect, test } from "bun:test";
import { MergeQueue } from "../src/index.ts";

const item = (id: string, agent = `a-${id}`) => ({ taskId: id, branch: `af/${id}`, agentId: agent, queuedAt: 0 });

test("enqueue dedupes by task, begin claims one at a time, finish releases", () => {
  const q = new MergeQueue();
  expect(q.enqueue(item("T-1"))).toEqual({ position: 1, deduped: false });
  expect(q.enqueue(item("T-2"))).toEqual({ position: 2, deduped: false });
  expect(q.enqueue(item("T-1")).deduped).toBe(true);
  expect(q.size).toBe(2);

  expect(q.begin()!.taskId).toBe("T-1");
  expect(q.begin()).toBeNull(); // busy
  expect(q.view()).toEqual({
    current: { taskId: "T-1", branch: "af/T-1", attempts: 1 },
    queue: [{ taskId: "T-2", agentId: "a-T-2", position: 1 }],
  });
  expect(q.position("T-1")).toBe(0);
  expect(q.position("T-2")).toBe(1);
  expect(q.position("T-9")).toBeNull();

  q.finish(false);
  expect(q.begin()!.taskId).toBe("T-2");
  expect(q.size).toBe(1);
});

test("finish(reopen) pushes to the back and counts attempts; drop removes queued items", () => {
  const q = new MergeQueue();
  q.enqueue(item("A"));
  q.enqueue(item("B"));
  q.begin(); // A
  q.finish(true); // A fails → back of the queue
  expect(q.view().queue.map((x) => x.taskId)).toEqual(["B", "A"]);
  expect(q.begin()!.taskId).toBe("B");
  q.finish(false);
  expect(q.begin()!.attempts).toBe(2); // A's second pass
  expect(q.drop("A")).toBe(false); // A is claimed, not queued
  q.finish(true);
  expect(q.drop("A")).toBe(true);
  expect(q.size).toBe(0);
});
