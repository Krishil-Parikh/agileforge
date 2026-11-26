// P10-13 end to end at the runner level: a real A2A worker (serveAgent) plays the developer, the real integrator
// merges. Attempt 1 commits a change that conflicts with what landed on integrated meanwhile; the runner enters
// integration mode (rebase left stopped, conflict report sent), attempt 2 arrives with mode=integration, the agent
// resolves the file, and the runner continues the rebase and merges.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveAgent } from "@agileforge/a2a";
import { git, INTEGRATED, isRebasing } from "@agileforge/gitops";
import { ensureDeveloper, ensureRepo, ProjectHub, runSingleTask } from "../src/index.ts";

test("merge conflict → integration mode → agent resolves → merged on top of integrated", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-integ-run-")));
  const rt = hub.create({
    name: "a",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  ensureRepo(rt);
  const repo = rt.project.repo_path;
  writeFileSync(join(repo, "routes.ts"), "a\nb\nc\n");
  git(repo, ["add", "-A"]);
  git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "routes"]);
  git(repo, ["branch", "-f", INTEGRATED, "HEAD"]);
  ensureDeveloper(rt, "dev-01");

  const seen: Array<{ mode?: string; body: string }> = [];
  const worker = serveAgent({
    agentId: "dev-01",
    role: "developer",
    description: "scripted dev",
    handle: async ({ message }) => {
      const d = message!.data as { worktree: string; mode?: string };
      seen.push({ ...(d.mode ? { mode: d.mode } : {}), body: message!.body });
      const ci = (cwd: string, msg: string) => {
        git(cwd, ["add", "-A"]);
        git(cwd, ["-c", "user.name=dev", "-c", "user.email=d@d", "commit", "-q", "-m", msg]);
      };
      if (!d.mode) {
        writeFileSync(join(d.worktree, "routes.ts"), "a\nMINE\nc\n");
        ci(d.worktree, "feat: mine");
        // Meanwhile another task lands on integrated, touching the same line.
        const tmp = join(repo, ".agileforge", "worktrees", "other");
        git(repo, ["worktree", "add", "-q", "-B", "af/other", tmp, INTEGRATED]);
        writeFileSync(join(tmp, "routes.ts"), "a\nTHEIRS\nc\n");
        ci(tmp, "feat: theirs");
        git(repo, ["branch", "-f", INTEGRATED, git(tmp, ["rev-parse", "HEAD"])]);
      } else {
        // Integration mode: resolve keeping both sides; the runner continues the rebase.
        expect(isRebasing(d.worktree)).toBe(true);
        writeFileSync(join(d.worktree, "routes.ts"), "a\nTHEIRS\nMINE\nc\n");
      }
      return { state: "completed", text: "done" };
    },
  });
  try {
    const host = { ensureWorker: async () => ({ url: worker.url, token: "" }) };
    const r = await runSingleTask(
      rt,
      {
        id: "T-1",
        title: "routes",
        req_ids: [],
        lane: "backend",
        depends_on: [],
        contracts: [],
        allowed_paths: [],
        acceptance: [],
        estimate: "S",
        test_command: "git --version",
      },
      host,
      { agentId: "dev-01", maxAttempts: 3 },
    );
    expect(r.stage).toBe("done");
    expect(seen.map((s) => s.mode ?? "development")).toEqual(["development", "integration"]);
    expect(seen[1]!.body).toContain("INTEGRATION MODE");
    expect(seen[1]!.body).toContain("routes.ts:");
    expect(seen[1]!.body).toContain("integration_continue");
    git(repo, ["checkout", "-q", INTEGRATED]);
    expect(readFileSync(join(repo, "routes.ts"), "utf8")).toBe("a\nTHEIRS\nMINE\nc\n");
    const types = rt.store
      .all<{ type: string }>("SELECT type FROM events WHERE project_id=$p", { p: rt.id })
      .map((e) => e.type);
    expect(types).toContain("git.conflict");
    expect(types).toContain("git.rebased");
  } finally {
    worker.stop();
  }
}, 120_000);
