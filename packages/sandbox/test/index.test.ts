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
}, 30_000); // first spawn probes for a working bash; a broken WSL launcher can take seconds to fail

test("canWrite honours the writable policy and blocks escapes", () => {
  const root = join(tmpdir(), "wt");
  const sb = new NoneSandbox({ writable: [root], denyRead: [], network: "none" });
  expect(sb.canWrite(join(root, "a", "b.ts"))).toBe(true);
  expect(sb.canWrite(join(root, "..", "evil.ts"))).toBe(false);
  expect(isInside(root, root)).toBe(true);
});

import { mkdtempSync as mk } from "node:fs";
import {
  agentPolicy,
  chooseSandbox,
  createSandbox,
  dockerArgs,
  dockerAvailable,
  srtAvailability,
  srtConfig,
} from "../src/index.ts";

test("agent policy: own worktree + private + tmp writable; secrets and other agents unreadable", () => {
  const p = agentPolicy({
    worktree: "/r/wt/dev-1",
    privateDir: "/h/agents/dev-1/private",
    otherPrivateDirs: ["/h/agents/dev-2/private"],
  });
  expect(p.writable.slice(0, 2)).toEqual(["/r/wt/dev-1", "/h/agents/dev-1/private"]);
  expect(p.denyRead.some((d) => d.endsWith(".ssh"))).toBe(true);
  expect(p.denyRead).toContain("/h/agents/dev-2/private");
  const cfg = srtConfig(p);
  expect(cfg.filesystem.allowWrite).toEqual(p.writable);
  expect(cfg.network.allowedDomains).toContain("registry.npmjs.org");
});

test("docker args mount only writable paths and drop capabilities", () => {
  const a = dockerArgs({ writable: ["/r/wt", "/tmp/x"], denyRead: [], network: "none" }, "/r/wt/src", "ls");
  expect(a).toContain("--network");
  expect(a).toContain("/r/wt:/workspace:rw");
  expect(a[a.indexOf("-w") + 1]).toBe("/workspace/src");
  expect(a).toContain("ALL");
});

test("selection falls back srt → docker → none and reports why", async () => {
  const c = await chooseSandbox("srt");
  expect(["srt", "docker", "none"]).toContain(c.kind);
  if (c.kind === "none") {
    expect(c.degraded).toBe(true);
    expect(c.skipped.map((s) => s.kind)).toEqual(["srt", "docker"]);
  }
}, 60_000);

const srtUp = (await srtAvailability()).available;
const dockerUp = dockerAvailable().available;

test.skipIf(!srtUp)(
  "srt: writes outside the worktree are blocked by the OS sandbox",
  async () => {
    const root = mk(join(tmpdir(), "af-srt-"));
    const outside = mk(join(tmpdir(), "af-srt-out-"));
    const sb = createSandbox("srt", { writable: [root], denyRead: [], network: "none" });
    const ok = await sb.run(`echo hi > "${join(root, "in.txt")}"`, { cwd: root });
    expect({ code: ok.exitCode, err: ok.stderr }).toEqual({ code: 0, err: expect.any(String) });
    const bad = await sb.run(`echo pwned > "${join(outside, "x.txt")}"`, { cwd: root });
    expect(bad.exitCode).not.toBe(0);
  },
  120_000,
);

test.skipIf(!dockerUp)(
  "docker: host paths outside the mounts are invisible",
  async () => {
    const root = mk(join(tmpdir(), "af-dk-"));
    const sb = createSandbox("docker", { writable: [root], denyRead: [], network: "none" });
    const r = await sb.run("ls /root/.ssh 2>&1 || echo nope", { cwd: root });
    expect(r.stdout).toContain("nope");
  },
  300_000,
);

test("srt availability is reported with a reason (diagnostic for CI logs)", async () => {
  const a = await srtAvailability();
  console.log(`[srt-availability] ${process.platform}: ${JSON.stringify(a)}`);
  expect(typeof a.available).toBe("boolean");
}, 60_000);
