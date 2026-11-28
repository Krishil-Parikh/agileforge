// Full call traces: written per process, merged and filtered by the API, credentials redacted.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectHub } from "@agileforge/orchestrator";
import { TraceWriter } from "@agileforge/shared";
import { HttpRouter } from "../src/http.ts";
import { tracesRoutes } from "../src/traces-api.ts";

test("traces: every process's records merged by time, filtered, summarised, secrets redacted", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-tr-")));
  const rt = hub.create({
    name: "t",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  const worker = new TraceWriter(join(rt.paths.logs, "trace"), "dev-01");
  rt.tracer.write({
    ts: 1000,
    kind: "llm",
    name: "proposal",
    agentId: "dev-01",
    input: {
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "plan the schema key=AIzaSyA12345678901234567890123456789012" }],
        },
      ],
    },
    output: { text: "use sqlite", toolCalls: [] },
  });
  worker.write({
    ts: 2000,
    kind: "tool",
    name: "write",
    agentId: "dev-01",
    taskId: "T-1",
    input: { path: "a.py" },
    output: { content: "created" },
  });
  worker.write({
    ts: 3000,
    kind: "memory",
    name: "memory_search",
    agentId: "dev-01",
    input: { q: "schema" },
    output: { content: "notes…" },
  });

  const r = new HttpRouter();
  tracesRoutes(r, { hub });
  const get = async (q: string) =>
    ((await (await r.handle(new Request(`http://x/projects/${rt.id}/traces${q}`)))!.json()) as { data: never }).data;

  const all = (await get("")) as { kind: string; ts: number; input: unknown }[];
  expect(all.map((x) => x.kind)).toEqual(["llm", "tool", "memory"]);
  expect(JSON.stringify(all[0]!.input)).toContain("[REDACTED]");
  expect(JSON.stringify(all[0]!.input)).not.toContain("AIzaSy");

  expect(((await get("?kind=memory,tool")) as unknown[]).length).toBe(2);
  expect(((await get("?task=T-1")) as unknown[]).length).toBe(1);
  expect(((await get("?q=sqlite")) as unknown[]).length).toBe(1);

  const sum = (await get("?summary=1")) as { id: string; preview: string; input?: unknown }[];
  expect(sum[0]!.input).toBeUndefined();
  expect(sum[0]!.preview).toContain("use sqlite");
  const one = (await get(`?id=${sum[1]!.id}`)) as { name: string; output: unknown };
  expect(one.name).toBe("write");
  expect(one.output).toEqual({ content: "created" });
});
