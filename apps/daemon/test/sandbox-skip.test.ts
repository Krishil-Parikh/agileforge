// Live-run fix: skipping the Windows sandbox install is remembered across worker registrations (daemon restarts).
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectHub } from "@agileforge/orchestrator";
import { HttpRouter } from "../src/http.ts";
import { internalRoutes } from "../src/internal.ts";

test("a skipped srt-windows card is not raised again on the next registration", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-srt-")));
  const rt = hub.create({
    name: "s",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  const r = new HttpRouter();
  const supervisor = { registered: () => undefined } as never;
  internalRoutes(r, { hub, supervisor, who: () => ({ projectId: rt.id, agentId: "dev-1" }) as never });
  const register = () =>
    r.handle(
      new Request("http://x/internal/workers/register", {
        method: "POST",
        body: JSON.stringify({
          url: "http://w",
          sandbox: { degraded: true, skipped: [{ kind: "srt", reason: "not provisioned", needsInstall: true }] },
        }),
      }),
    );
  const cards = () => rt.repos.approvals.where({ project_id: rt.id, kind: "env_install" });

  await register();
  expect(cards().length).toBe(1);
  await register(); // still pending: deduped
  expect(cards().length).toBe(1);
  const card = cards()[0]!;
  await r.handle(
    new Request(`http://x/projects/${rt.id}/approvals/${card.id}`, {
      method: "POST",
      body: JSON.stringify({ decision: "skipped", response: { option: "skip" } }),
    }),
  );
  await register(); // after a skip: never again
  expect(cards().length).toBe(1);
}, 30_000);
