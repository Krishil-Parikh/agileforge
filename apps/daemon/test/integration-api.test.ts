// P10-13: /internal/projects/:id/integration continues the stopped rebase in the CALLING agent's worktree.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWorktree, git, INTEGRATED, isRebasing, revParse, startIntegration, worktreeDir } from "@agileforge/gitops";
import { ensureRepo, ProjectHub } from "@agileforge/orchestrator";
import { HttpRouter } from "../src/http.ts";
import { integrationApiRoutes } from "../src/integration-api.ts";

const commit = (cwd: string, file: string, text: string, msg: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, ["add", "-A"]);
  git(cwd, ["commit", "-q", "-m", msg]);
  return git(cwd, ["rev-parse", "HEAD"]);
};

test("integration route: unresolved → report; resolved → rebased; other agents and tokens refused", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-integ-api-")));
  const rt = hub.create({
    name: "a",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureRepo(rt);
  const repo = rt.project.repo_path;
  commit(repo, "routes.ts", "a\nb\nc\n", "base");
  git(repo, ["branch", "-f", INTEGRATED, "HEAD"]);
  const base = revParse(repo, INTEGRATED);
  const wt = worktreeDir(repo, "dev-01");
  const other = worktreeDir(repo, "dev-02");
  addWorktree(repo, wt, "af/T-1", base);
  addWorktree(repo, other, "af/T-2", base);
  commit(wt, "routes.ts", "a\nMINE\nc\n", "T-1");
  git(repo, ["branch", "-f", INTEGRATED, commit(other, "routes.ts", "a\nTHEIRS\nc\n", "T-2")]);
  expect(startIntegration(wt, INTEGRATED).status).toBe("conflicts");
  rt.tx(() => {
    for (const [id, path] of [
      ["dev-01", wt],
      ["dev-02", other],
    ] as const)
      rt.repos.agents.insert({
        id,
        project_id: rt.id,
        role: "developer",
        display_name: id,
        lane: null,
        skills_json: "[]",
        model_profile: "dev",
        mode: "integration",
        status: "working",
        a2a_endpoint: null,
        worktree_path: path,
        session_file: "/x",
        session_leaf_id: null,
        tokens_in: 0,
        tokens_cached: 0,
        tokens_out: 0,
        cost_usd: 0,
      });
  });
  const r = new HttpRouter();
  integrationApiRoutes(r, {
    hub,
    who: (req) => {
      const t = req.headers.get("authorization");
      return t === "Bearer t1"
        ? { projectId: rt.id, agentId: "dev-01" }
        : t === "Bearer t2"
          ? { projectId: rt.id, agentId: "dev-02" }
          : undefined;
    },
  });
  const call = async (token?: string) => {
    const res = await r.handle(
      new Request(`http://x/internal/projects/${rt.id}/integration`, {
        method: "POST",
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body: JSON.stringify({ action: "continue" }),
      }),
    );
    return { status: res!.status, body: ((await res!.json()) as { data: { status: string; report: string } }).data };
  };
  expect((await call()).status).toBe(404);
  expect((await call("t2")).body.status).toBe("not_integrating"); // dev-02's worktree is not mid-rebase
  const u = await call("t1");
  expect(u.body.status).toBe("unresolved");
  expect(u.body.report).toContain("routes.ts:");
  writeFileSync(join(wt, "routes.ts"), "a\nTHEIRS\nMINE\nc\n");
  expect((await call("t1")).body.status).toBe("rebased");
  expect(isRebasing(wt)).toBe(false);
  expect(git(wt, ["rev-parse", "HEAD~1"])).toBe(revParse(repo, INTEGRATED));
}, 60_000);
