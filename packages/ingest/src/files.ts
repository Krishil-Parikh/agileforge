// Repo file listing for ingestion: tracked + untracked-not-ignored files (git ls-files), never .agileforge/.
import { gitRaw } from "@agileforge/gitops";

const SKIP = /^(\.agileforge\/|\.team-memory\/|node_modules\/|vendor\/|dist\/|build\/|\.venv\/|target\/)/;

export function repoFiles(repo: string): string[] {
  const r = gitRaw(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  return r.out
    .split("\0")
    .map((f) => f.trim())
    .filter((f) => f && !SKIP.test(f))
    .sort();
}
