// Requirements traceability matrix (TA §19.1; plan P11-01): REQ → tasks → commits → tests → last result.
// Rebuildable from git alone: commits and tasks come from the §17.3 trailers (`Task: T-014`, `Reqs: REQ-001, …`)
// on the given ref; tests are the test files at that ref that name the REQ id, plus any test ids in a supplied run
// that name it; "last result" comes from that run (typically the verifier's run on the final integrated SHA).
import { gitRaw } from "@agileforge/gitops";

export interface RtmTestResult {
  id: string;
  status: "passed" | "failed" | "skipped" | "flaky";
  message?: string;
}

export interface RtmCommit {
  sha: string;
  task: string | null;
  subject: string;
}

export interface RtmRow {
  req: string;
  tasks: string[];
  commits: RtmCommit[];
  /** Test files at the ref that mention the REQ id. */
  testFiles: string[];
  /** Results from the supplied run whose id (or file) names the REQ. */
  results: RtmTestResult[];
  status: "passing" | "failing" | "untested" | "unimplemented";
}

const TEST_FILE = /(^|\/)(test|tests|qa|__tests__)\/|[._-](test|spec)\.[a-z]+$|^test_.*\.py$|\/test_[^/]*\.py$/i;

/** Commits on `ref` with their trailers (one `git log` call). */
export function trailerCommits(repo: string, ref: string): Array<RtmCommit & { reqs: string[] }> {
  const SEP = "\u001e";
  const r = gitRaw(repo, ["log", ref, `--format=%H%x1f%s%x1f%B${SEP}`]);
  if (r.code !== 0) return [];
  return r.out
    .split(SEP)
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => {
      const [sha, subject, body = ""] = c.split("\u001f");
      const task = /^Task:\s*(T-\d+)\s*$/m.exec(body)?.[1] ?? null;
      const reqs = (/^Reqs:\s*(.+)$/m.exec(body)?.[1] ?? "").match(/REQ-\d+/g) ?? [];
      return { sha: sha!, subject: subject ?? "", task, reqs: [...new Set(reqs)] };
    });
}

/** Test files at `ref` that contain the REQ id (git grep on the tree, no checkout). */
function testFilesNaming(repo: string, ref: string, req: string): string[] {
  const r = gitRaw(repo, ["grep", "-l", "-w", "-F", req, ref, "--"]);
  if (r.code !== 0) return [];
  return r.out
    .split("\n")
    .map((l) => l.trim().replace(`${ref}:`, ""))
    .filter((f) => f && TEST_FILE.test(f));
}

/**
 * Does a test result belong to `req`? Its id names the REQ (`REQ-001`, `req_001`, `req001`; digits bounded) or it
 * came from one of the REQ's test files, written as a path (`qa/acceptance/test_req_001.py`, JS runners) or as a
 * dotted module (`qa.acceptance.test_req_001`, pytest JUnit). Live run: every pytest result was invisible to the
 * verifier, so all 8 REQs of a passing project were "NOT MET — no test covers it".
 */
export function resultMatches(id: string, req: string, files: readonly string[]): boolean {
  const low = id.toLowerCase().replace(/\\/g, "/");
  const m = /^([a-z]+)[-_ ]?(\d+)$/i.exec(req);
  if (m && new RegExp(`(^|[^a-z0-9])${m[1]!.toLowerCase()}[-_ ]?${m[2]}(?!\\d)`).test(low)) return true;
  if (!m && low.includes(req.toLowerCase())) return true;
  return files.some((f) => {
    const path = f.toLowerCase().replace(/\\/g, "/");
    const stem = path.replace(/\.[^./]+$/, "");
    return low.includes(path) || low.includes(stem) || low.includes(stem.replace(/\//g, "."));
  });
}

export function buildRtm(o: { repo: string; ref: string; reqIds: string[]; run?: RtmTestResult[] }): RtmRow[] {
  const commits = trailerCommits(o.repo, o.ref);
  return o.reqIds.map((req) => {
    const mine = commits.filter((c) => c.reqs.includes(req));
    const testFiles = testFilesNaming(o.repo, o.ref, req);
    const results = (o.run ?? []).filter((t) => resultMatches(t.id, req, testFiles));
    const status: RtmRow["status"] = !mine.length
      ? "unimplemented"
      : !results.length
        ? "untested"
        : results.some((t) => t.status === "failed")
          ? "failing"
          : "passing";
    return {
      req,
      tasks: [...new Set(mine.map((c) => c.task).filter((t): t is string => !!t))].sort(),
      commits: mine.map(({ sha, task, subject }) => ({ sha, task, subject })),
      testFiles,
      results,
      status,
    };
  });
}

/** Markdown table for `.team-memory/rtm.md` and the verifier report. */
export function renderRtm(rows: RtmRow[]): string {
  const lines = ["| REQ | Tasks | Commits | Tests | Last result |", "|---|---|---|---|---|"];
  for (const r of rows) {
    const res = r.results.length
      ? `${r.results.filter((t) => t.status === "passed").length}/${r.results.length} passed`
      : "—";
    lines.push(
      `| ${r.req} | ${r.tasks.join(", ") || "—"} | ${r.commits.map((c) => c.sha.slice(0, 7)).join(", ") || "—"} | ${r.testFiles.join(", ") || "—"} | ${r.status} (${res}) |`,
    );
  }
  return lines.join("\n");
}
