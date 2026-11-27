// P12-05 endpoints: /qa/run (real suite on integrated), /verify (report only), /standup (sprint only), /agents/:aid/mode.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putDoc } from "@agileforge/docs";
import { git, INTEGRATED } from "@agileforge/gitops";
import type { LLMClient } from "@agileforge/llm";
import { docsFs, ensureDeveloper, ensureRepo, ProjectHub } from "@agileforge/orchestrator";
import { actionsRoutes } from "../src/actions-api.ts";
import { HttpRouter } from "../src/http.ts";

test("qa run, verify (report only), standup guard, agent mode", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-act-")));
  const rt = hub.create({
    name: "a",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureDeveloper(rt, "dev-01");
  const repo = ensureRepo(rt);
  putDoc(docsFs(rt), "PRD.md", "# PRD\n## Requirements\n### REQ-001: Create\nAcceptance criteria:\n- returns 201\n");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "a", scripts: { test: "bun test" } }));
  mkdirSync(join(repo, "test"), { recursive: true });
  writeFileSync(
    join(repo, "test", "a.test.ts"),
    'import { expect, test } from "bun:test";\ntest("REQ-001 returns 201", () => expect(201).toBe(201));\n',
  );
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "-m",
    "feat: a\n\nTask: T-001\nReqs: REQ-001",
  ]);
  git(repo, ["branch", "-f", INTEGRATED, "HEAD"]);
  const steered: string[] = [];
  const llm = {
    structured: async (req: { attribution: { purpose: string } }) => ({
      value: req.attribution.purpose === "verifier_judge" ? { covers: true, reason: "asserts 201" } : {},
    }),
  } as unknown as LLMClient;
  const r = new HttpRouter();
  actionsRoutes(r, { hub, llm, nudge: () => undefined, steer: async (_p, a, t) => (steered.push(`${a}: ${t}`), true) });
  const post = async (path: string, body: unknown = {}) => {
    const res = (await r.handle(
      new Request(`http://x/projects/${rt.id}${path}`, { method: "POST", body: JSON.stringify(body) }),
    ))!;
    return { status: res.status, data: ((await res.json()) as { data?: Record<string, unknown> }).data };
  };
  const qa = await post("/qa/run");
  expect(qa.data).toMatchObject({ passed: 1, failed: 0, ok: true });
  const v = await post("/verify");
  expect(String(v.data!.detail)).toContain("all MET");
  expect(rt.repos.approvals.where({ project_id: rt.id, kind: "merge_to_main" })).toHaveLength(0); // report only
  expect((await post("/standup")).status).toBe(409); // not in an active sprint
  expect((await post("/agents/dev-01/mode", { mode: "nonsense" })).status).toBe(400);
  expect((await post("/agents/dev-01/mode", { mode: "debugging" })).data).toMatchObject({
    requested: true,
    mode: "debugging",
  });
  expect(steered[0]).toContain("Switch to DEBUGGING mode");
}, 60_000);
