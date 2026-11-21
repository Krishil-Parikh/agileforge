import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openControlStore } from "@agileforge/store";
import {
  DaemonClient,
  discover,
  EventLog,
  PROTOCOL_VERSION,
  readService,
  sseResponse,
  writeService,
} from "../src/index.ts";

test("discover finds a healthy daemon via service.json and the client follows SSE with resume", async () => {
  const dir = mkdtempSync(join(tmpdir(), "af-svc-"));
  const file = join(dir, "service.json");
  const store = openControlStore(":memory:");
  const log = new EventLog(store);
  const token = "secret-token";
  let drop = true;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (req.headers.get("authorization") !== `Bearer ${token}`) return new Response("no", { status: 401 });
      const u = new URL(req.url);
      if (u.pathname === "/health") return Response.json({ pid: process.pid, protocol: PROTOCOL_VERSION });
      if (u.pathname.endsWith("/stream")) {
        const ac = new AbortController();
        if (drop) {
          drop = false;
          setTimeout(() => ac.abort(), 50); // simulate a dropped connection
        }
        return sseResponse(log, { projectId: "p", after: Number(u.searchParams.get("after") ?? 0), signal: ac.signal });
      }
      return new Response("nf", { status: 404 });
    },
  });
  writeService(
    { id: "x", version: "0", url: `http://127.0.0.1:${server.port}`, pid: process.pid, token, startedAt: 0 },
    file,
  );
  expect(readService(file)?.token).toBe(token);
  const ep = await discover(file);
  expect(ep?.token).toBe(token);

  store.tx(() => log.append("p", "tl", { type: "project.paused", payload: {} }));
  const client = new DaemonClient(ep!);
  const seen: number[] = [];
  const states: string[] = [];
  const ac = new AbortController();
  const done = client.follow("p", 0, (e) => seen.push(e.seq), { signal: ac.signal, onState: (s) => states.push(s) });
  await Bun.sleep(150);
  store.tx(() => log.append("p", "tl", { type: "project.resumed", payload: {} }));
  for (let i = 0; i < 40 && seen.length < 2; i++) await Bun.sleep(50);
  ac.abort();
  await done;
  server.stop(true);
  expect(seen).toEqual([1, 2]);
  expect(states).toContain("offline");
});
