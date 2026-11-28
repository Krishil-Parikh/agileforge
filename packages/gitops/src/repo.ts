// Repository normalisation (TA §12.2): greenfield init, local folder with/without .git, GitHub clone;
// then the `integrated` branch and the .agileforge/.team-memory skeleton.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultBranch, git, gitRaw, isRepo, tryRevParse } from "./git.ts";

export const INTEGRATED = "integrated";

export type RepoSource =
  | { type: "greenfield" }
  | { type: "local_dir"; path: string; mode: "in_place" | "isolated" }
  | { type: "github_url"; url: string };

export interface RepoInfo {
  path: string;
  defaultBranch: string;
  integratedSha: string;
  created: boolean;
}

function baselineCommit(path: string, message: string): void {
  git(path, ["add", "-A"]);
  git(path, ["commit", "-q", "--allow-empty", "-m", message]);
}

/** Creates or adopts the repo at `target` (for in_place, `target` is the user's folder). */
export function normaliseRepo(source: RepoSource, target: string): RepoInfo {
  let created = false;
  if (source.type === "github_url") {
    if (!existsSync(join(target, ".git"))) {
      mkdirSync(target, { recursive: true });
      git(target, ["clone", "-q", source.url, "."]);
      created = true;
    }
  } else if (source.type === "local_dir") {
    if (source.mode === "isolated") {
      if (!existsSync(join(target, ".git"))) {
        mkdirSync(target, { recursive: true });
        if (isRepo(source.path)) git(target, ["clone", "-q", "--no-hardlinks", source.path, "."]);
        else {
          // No .git: copy the tree, then make a baseline commit.
          Bun.spawnSync(
            process.platform === "win32"
              ? ["robocopy", source.path, target, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/XD", "node_modules"]
              : ["cp", "-R", `${source.path}/.`, target],
            { windowsHide: true },
          );
          git(target, ["init", "-q", "-b", "main"]);
          baselineCommit(target, "chore: baseline import");
        }
        created = true;
      }
    } else if (!isRepo(target)) {
      git(target, ["init", "-q", "-b", "main"]);
      baselineCommit(target, "chore: baseline import");
      created = true;
    }
  } else if (!existsSync(join(target, ".git"))) {
    mkdirSync(target, { recursive: true });
    git(target, ["init", "-q", "-b", "main"]);
    baselineCommit(target, "chore: empty baseline");
    created = true;
  }
  if (!tryRevParse(target, "HEAD")) baselineCommit(target, "chore: empty baseline");
  const def = defaultBranch(target);
  if (!tryRevParse(target, INTEGRATED)) git(target, ["branch", INTEGRATED, tryRevParse(target, def) ? def : "HEAD"]);
  // Byte-exact working trees (checkpoint restore compares bytes): no CRLF conversion in managed repos.
  git(target, ["config", "core.autocrlf", "false"]);
  writeSkeleton(target);
  return { path: target, defaultBranch: def, integratedSha: tryRevParse(target, INTEGRATED)!, created };
}

/** .agileforge/ (config, worktrees — excluded from git) and .team-memory/ (tracked project memory). */
export function writeSkeleton(repo: string): void {
  for (const d of [
    ".agileforge",
    ".agileforge/worktrees",
    ".team-memory",
    ".team-memory/docs",
    ".team-memory/decisions",
    ".team-memory/contracts",
    ".team-memory/sprints",
    ".team-memory/datasets",
    ".team-memory/graph",
    ".team-memory/sources",
  ]) {
    mkdirSync(join(repo, d), { recursive: true });
  }
  const exclude = join(
    gitRaw(repo, ["rev-parse", "--git-common-dir"]).out.trim() || join(repo, ".git"),
    "info",
    "exclude",
  );
  const excludePath = exclude.startsWith("/") || /^[A-Za-z]:/.test(exclude) ? exclude : join(repo, exclude);
  mkdirSync(join(excludePath, ".."), { recursive: true });
  const cur = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
  // Local excludes (shared by every worktree; nothing tracked changes): AgileForge's own dirs plus build/test
  // artifacts that running a task's tests leaves behind — they must never ride along in an agent's commit.
  let text = cur;
  for (const line of [
    ".agileforge/worktrees/",
    ".agileforge/cache/",
    "__pycache__/",
    "*.pyc",
    ".pytest_cache/",
    "node_modules/",
    // Local virtualenvs a developer creates to run the gate (live run: venv/ made git_commit overflow the
    // Windows command line). Project files never live there.
    "venv/",
    ".venv/",
  ]) {
    if (text.split(/\r?\n/).includes(line)) continue;
    const add = `${text.endsWith("\n") || !text ? "" : "\n"}${line}\n`;
    appendFileSync(excludePath, add);
    text += add;
  }
  const keep = join(repo, ".team-memory", "index.md");
  if (!existsSync(keep))
    writeFileSync(
      keep,
      "---\nid: index\ntype: index\nstatus: active\n---\n# Team memory\n\n(generated after ingestion)\n",
    );
}
