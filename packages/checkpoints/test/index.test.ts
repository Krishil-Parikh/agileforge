import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWorktree, git, INTEGRATED, normaliseRepo, revParse, worktreeDir } from "@agileforge/gitops";
import { openControlStore, Repos } from "@agileforge/store";
import { carryRows, createCheckpoint, discardPreview, restoreCheckpoint } from "../src/index.ts";

test("checkpoint → mutate everything → restore is a byte-equal fork; old timeline stays browsable", async () => {
  const root = mkdtempSync(join(tmpdir(), "af-ckpt-"));
  const repo = join(root, "repo");
  normaliseRepo({ type: "greenfield" }, repo);
  const wt = worktreeDir(repo, "dev-01");
  addWorktree(repo, wt, "af/T-1", revParse(repo, INTEGRATED));
  writeFileSync(join(wt, "a.txt"), "committed\n");
  git(wt, ["add", "-A"]);
  git(wt, ["commit", "-q", "-m", "a"]);
  writeFileSync(join(wt, "wip.txt"), "uncommitted work\n");
  mkdirSync(join(repo, ".team-memory", "decisions"), { recursive: true });
  writeFileSync(join(repo, ".team-memory", "decisions", "dec-1.md"), "keep sqlite\n");

  const control = join(root, "control.sqlite");
  const store = openControlStore(control);
  const r = new Repos(store);
  r.projects.insert({
    id: "p",
    name: "x",
    problem_statement: "x",
    source_type: "greenfield",
    source_uri: null,
    repo_path: repo,
    workspace_mode: "isolated",
    phase: "sprint_active",
    paused: 0,
    complexity_score: null,
    degraded_modes_json: "[]",
    active_checkpoint_id: null,
    timeline_id: "tl_A",
    created_at: 1,
    updated_at: 1,
  });
  store.run(
    "INSERT INTO events (project_id, timeline_id, ts, type, payload_json) VALUES ('p','tl_A',1,'project.created','{}')",
  );
  const integratedAtCkpt = revParse(repo, INTEGRATED);
  const ck = await createCheckpoint({
    store,
    projectId: "p",
    repo,
    snapshotsDir: join(root, "snapshots"),
    kind: "standup_complete",
    label: "Sprint 1 · Standup 1",
    cursors: { "dev-01": { sessionFile: "s.jsonl", leafId: "ent_5", worktree: wt } },
  });
  expect(existsSync(ck.db_snapshot_path)).toBe(true);

  // Mutate code, memory, DB and integrated after the checkpoint.
  writeFileSync(join(wt, "a.txt"), "changed later\n");
  writeFileSync(join(wt, "later.txt"), "later\n");
  writeFileSync(join(repo, ".team-memory", "decisions", "dec-1.md"), "switch to postgres\n");
  git(repo, ["update-ref", "refs/heads/integrated", revParse(wt, "HEAD")]);
  r.projects.update("p", { phase: "sprint_review" });
  store.run(
    "INSERT INTO events (project_id, timeline_id, ts, type, payload_json) VALUES ('p','tl_A',2,'git.merged','{}')",
  );
  const ck2 = await createCheckpoint({
    store,
    projectId: "p",
    repo,
    snapshotsDir: join(root, "snapshots"),
    kind: "sprint_review",
    label: "Sprint 1 · Review",
    cursors: {},
  });
  expect(ck2.parent_id).toBe(ck.id);
  const preview = discardPreview(store, ck.id);
  expect(preview).toMatchObject({ laterCheckpoints: 1, merges: 1 });

  const carry = carryRows(store, "p");
  store.close();
  const leaves: string[] = [];
  const res = restoreCheckpoint({
    controlPath: control,
    repo,
    checkpoint: ck,
    carry,
    setLeaf: (a, _f, l) => leaves.push(`${a}:${l}`),
  });

  expect(readFileSync(join(wt, "a.txt"), "utf8")).toBe("committed\n");
  expect(readFileSync(join(wt, "wip.txt"), "utf8")).toBe("uncommitted work\n");
  expect(existsSync(join(wt, "later.txt"))).toBe(false);
  expect(git(wt, ["status", "--porcelain"])).toContain("wip.txt"); // still uncommitted, as it was
  expect(readFileSync(join(repo, ".team-memory", "decisions", "dec-1.md"), "utf8")).toBe("keep sqlite\n");
  expect(revParse(repo, INTEGRATED)).toBe(integratedAtCkpt);
  expect(leaves).toEqual(["dev-01:ent_5"]);

  const s2 = openControlStore(control);
  const p = new Repos(s2).projects.require("p");
  expect(p.phase).toBe("sprint_active"); // DB rewound
  expect(p.timeline_id).toBe(res.newTimelineId);
  expect(p.timeline_id).not.toBe("tl_A");
  const cks = new Repos(s2).checkpointsFor("p").map((c) => c.id);
  expect(cks).toEqual([ck.id, ck2.id]); // the later checkpoint is still browsable
  expect(s2.all("SELECT * FROM events WHERE type='git.merged'").length).toBe(1);
  s2.close();
}, 120_000);
