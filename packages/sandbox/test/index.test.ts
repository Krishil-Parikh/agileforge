import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isInside, NoneSandbox } from "../src/index.ts";

test("none sandbox runs commands, streams output, times out", async () => {
  const sb = new NoneSandbox({ writable: [tmpdir()], denyRead: [], network: "all" });
  const chunks: string[] = [];
  const r = await sb.run("echo hello", { cwd: tmpdir(), onOutput: (c) => chunks.push(c) });
  expect(r.exitCode).toBe(0);
  expect(r.stdout.trim()).toBe("hello");
  expect(chunks.join("")).toContain("hello");
  const slow = await sb.run("sleep 5", { cwd: tmpdir(), timeoutMs: 200 });
  expect(slow.timedOut).toBe(true);
});

test("canWrite honours the writable policy and blocks escapes", () => {
  const root = join(tmpdir(), "wt");
  const sb = new NoneSandbox({ writable: [root], denyRead: [], network: "none" });
  expect(sb.canWrite(join(root, "a", "b.ts"))).toBe(true);
  expect(sb.canWrite(join(root, "..", "evil.ts"))).toBe(false);
  expect(isInside(root, root)).toBe(true);
});
