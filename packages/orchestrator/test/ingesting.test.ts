import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "@agileforge/gitops";
import {
  ingestingRunner,
  ingestReport,
  initializingRunner,
  LifecycleDriver,
  ProjectHub,
  preflightRunner,
} from "../src/index.ts";

test("driver: initializing → preflight → ingesting → team_forming with post_ingestion checkpoint", async () => {
  const home = mkdtempSync(join(tmpdir(), "af-ingrun-"));
  const src = mkdtempSync(join(tmpdir(), "af-ingrun-src-"));
  writeFileSync(join(src, "app.ts"), "export function hello() { return world(); }\nfunction world() { return 1; }\n");
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "i",
    problemStatement: "Say hello",
    sourceType: "local_dir",
    sourceUri: src,
    workspaceMode: "isolated",
  });
  rt.tx(() =>
    rt.store.run("INSERT OR REPLACE INTO project_inputs (key, value_json) VALUES ('wizard', $v)", {
      v: JSON.stringify({ constraints: "- keep it tiny" }),
    }),
  );
  const driver = new LifecycleDriver().register(
    initializingRunner,
    preflightRunner({ auto: "skip", needs: [] }),
    ingestingRunner(),
  );
  expect(await driver.advance(rt)).toBe("team_forming");
  const types = rt.log.after(rt.id, 0).map((e) => e.type);
  expect(types).toContain("ingest.progress");
  expect(types).toContain("ingest.completed");
  const ck = rt.store.all<{ kind: string }>("SELECT kind FROM checkpoints ORDER BY created_at");
  expect(ck.map((c) => c.kind)).toEqual(expect.arrayContaining(["project_start", "post_ingestion"]));
  const rep = ingestReport(rt)!;
  expect(rep.graph.nodes).toBeGreaterThan(1);
  expect(JSON.parse(rt.project.degraded_modes_json)).toEqual(["no_embeddings"]);
  expect(rep.graph.producer).toBe("agileforge-graphify");
  expect(rep.graph.communities).toBeGreaterThan(0);
  // The vault is committed onto integrated, so every worktree sees the same project memory.
  expect(git(rt.project.repo_path, ["show", "integrated:.team-memory/constraints.md"])).toContain("keep it tiny");
  expect(git(rt.project.repo_path, ["ls-tree", "--name-only", "integrated:.team-memory/graph"])).toContain(
    "graph.json",
  );
}, 120_000);
