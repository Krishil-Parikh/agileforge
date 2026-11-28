// Live run: a daemon blocked ~8 s on the environment scan missed the 1.5 s health check, the CLI started a second
// daemon, and both drove the same project (duplicate ingestion, a lost race on refs/heads/integrated, a stuck
// lifecycle). A daemon that is alive but slow is waited for, never replaced.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensure, liveness, PROTOCOL_VERSION, type ServiceInfo, writeService } from "../src/service.ts";

function fakeDaemon(slowFirst: number) {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch() {
      if (calls++ < slowFirst) await Bun.sleep(1800);
      return Response.json({ pid: process.pid, protocol: PROTOCOL_VERSION });
    },
  });
  const info: ServiceInfo = {
    id: "svc_test",
    version: "0",
    url: `http://127.0.0.1:${server.port}`,
    pid: process.pid,
    token: "t",
    startedAt: Date.now(),
  };
  return { server, info };
}

test("a busy daemon is waited for; ensure never spawns a second one", async () => {
  const { server, info } = fakeDaemon(2);
  const file = join(mkdtempSync(join(tmpdir(), "af-svc-")), "service.json");
  writeService(info, file);
  let spawned = false;
  const ep = await ensure({
    file,
    command: ["definitely-not-a-real-binary-af"],
    onStart: () => {
      spawned = true;
    },
  });
  expect(spawned).toBe(false);
  expect(ep.url).toBe(info.url);
  server.stop(true);
}, 20_000);

test("liveness: busy while the process is alive and slow; dead once the pid is gone or nothing listens", async () => {
  const { server, info } = fakeDaemon(1);
  expect(await liveness(info, 300)).toBe("busy");
  expect(await liveness(info)).toBe("ready");
  server.stop(true);
  expect(await liveness(info)).toBe("dead");
  expect(await liveness({ ...info, pid: 999_999_999 })).toBe("dead");
});
