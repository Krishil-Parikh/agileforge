// Verifier (TA §19.2; plan P11-02). For each REQ: collect evidence (RTM rows), run the tests on the final integrated
// SHA, write a probe test when none exists (or the judge calls the coverage weak), judge whether a passing test
// actually covers the acceptance criteria, and mark MET / NOT MET. "The verifier never accepts 'the developer said
// it's done'": every verdict cites a test that ran in this verification. Gaps become backlog items.
// The model-backed steps (probe author, judge) and the test runner are injected: `qa` stays LLM-free (§6.3).
import { buildRtm, type RtmRow, type RtmTestResult, resultMatches } from "./rtm.ts";

export interface RequirementSpec {
  id: string;
  title: string;
  acceptance: string[];
}

export interface ProbeTest {
  path: string;
  content: string;
}

export interface VerifierPorts {
  /** Run the suite on the verification worktree (final integrated SHA + any probes written so far). */
  runTests(): Promise<RtmTestResult[]>;
  /** Write a probe test file into the verification worktree (never into integrated). */
  writeProbe(p: ProbeTest): void;
  /** Remove a probe that could not even be collected (it is the probe's fault, not the app's). */
  removeProbe?(path: string): void;
  /** Author a probe test for a REQ with no (or weak) coverage; null when it cannot. */
  authorProbe(req: RequirementSpec, why: string, existing: string[]): Promise<ProbeTest | null>;
  /** Does the passing test evidence cover the acceptance criteria? */
  judge(
    req: RequirementSpec,
    evidence: { tests: RtmTestResult[]; sources: string[] },
  ): Promise<{ covers: boolean; reason: string }>;
  /** Source of a test file at the verification worktree (for the judge). */
  readTest(path: string): string | null;
}

export type Verdict = "MET" | "NOT_MET";

export interface RequirementVerdict {
  req: string;
  title: string;
  verdict: Verdict;
  reason: string;
  /** Test ids that ran in THIS verification and back the verdict. */
  evidence: string[];
  probes: string[];
  rtm: RtmRow;
}

export interface VerificationReport {
  sha: string;
  verdicts: RequirementVerdict[];
  allMet: boolean;
  /** Backlog items for the next sprint, one per NOT MET requirement. */
  gaps: Array<{ req: string; title: string; reason: string }>;
}

export const MAX_PROBES_PER_REQ = 2;

export async function verify(o: {
  repo: string;
  sha: string;
  requirements: RequirementSpec[];
  ports: VerifierPorts;
}): Promise<VerificationReport> {
  const { ports } = o;
  let run = await ports.runTests();
  const probes = new Map<string, string[]>();
  const verdicts: RequirementVerdict[] = [];

  for (const req of o.requirements) {
    let reason = "";
    let verdict: Verdict | null = null;
    let probeError: string | null = null;
    let row = buildRtm({ repo: o.repo, ref: o.sha, reqIds: [req.id], run })[0]!;
    for (let attempt = 0; verdict === null; attempt++) {
      const mine = matching(run, req.id, [...row.testFiles, ...(probes.get(req.id) ?? [])]);
      const failed = mine.filter((t) => t.status === "failed");
      if (failed.length) {
        verdict = "NOT_MET";
        reason = `failing: ${failed.map((t) => `${t.id}${t.message ? ` (${t.message.slice(0, 160)})` : ""}`).join("; ")}`;
        break;
      }
      let why = "no test covers it";
      const lastProbeError = probeError;
      probeError = null;
      // Every file the matching results came from, not only files that spell out the REQ id (live run: the real
      // browser test tests/test_req_008_ui.py never said "REQ-008", so the judge only ever saw a weaker test).
      const testFiles = [...new Set([...row.testFiles, ...resultFiles(mine)])];
      if (mine.length) {
        const sources = [...new Set([...testFiles, ...(probes.get(req.id) ?? [])])]
          .map((f) => ports.readTest(f))
          .filter((s): s is string => !!s);
        const j = await ports.judge(req, { tests: mine, sources });
        if (j.covers) {
          verdict = "MET";
          reason = j.reason;
          break;
        }
        why = `coverage judged weak: ${j.reason}`;
      }
      if (lastProbeError) why = `${why}; ${lastProbeError}`;
      if (attempt >= MAX_PROBES_PER_REQ) {
        verdict = "NOT_MET";
        reason = `${why} (no adequate test after ${MAX_PROBES_PER_REQ} probe(s))`;
        break;
      }
      const probe = await ports.authorProbe(req, why, testFiles);
      if (!probe) {
        verdict = "NOT_MET";
        reason = `${why}; no probe test could be written`;
        break;
      }
      ports.writeProbe(probe);
      probes.set(req.id, [...(probes.get(req.id) ?? []), probe.path]);
      run = await ports.runTests(); // probes run with the whole suite on the same SHA
      // A probe that cannot even be collected (wrong import, wrong fixture) says nothing about the app: drop it and
      // hand the error to the next attempt (live run: a probe importing SQLAlchemy in a sqlite3 project).
      const own = run.filter(
        (t) => resultMatches(t.id, req.id, [probe.path]) && t.id.includes(probeModule(probe.path)),
      );
      if (own.length && own.every((t) => t.status === "failed" && COLLECTION.test(t.message ?? ""))) {
        ports.removeProbe?.(probe.path);
        probes.set(
          req.id,
          (probes.get(req.id) ?? []).filter((x) => x !== probe.path),
        );
        run = run.filter((t) => !own.includes(t));
        probeError = `the previous probe ${probe.path} could not run (${own[0]!.message?.slice(0, 200)}); use only the imports, fixtures and routes the existing tests use`;
      }
      row = buildRtm({ repo: o.repo, ref: o.sha, reqIds: [req.id], run })[0]!;
    }
    const evidence = matching(run, req.id, [...row.testFiles, ...(probes.get(req.id) ?? [])]).map((t) => t.id);
    verdicts.push({
      req: req.id,
      title: req.title,
      verdict,
      reason,
      evidence,
      probes: probes.get(req.id) ?? [],
      rtm: row,
    });
  }
  const gaps = verdicts
    .filter((v) => v.verdict === "NOT_MET")
    .map((v) => ({ req: v.req, title: v.title, reason: v.reason }));
  return { sha: o.sha, verdicts, allMet: gaps.length === 0, gaps };
}

const COLLECTION = /collection failure|ImportError|ModuleNotFoundError|SyntaxError|cannot import|NameError/i;
const probeModule = (path: string) => path.replace(/\.[^./]+$/, "").replace(/[\\/]/g, ".");

/** Test files the results came from: pytest ids are dotted modules (a.b.test_x > name), JS ids start with a path. */
export function resultFiles(results: readonly RtmTestResult[]): string[] {
  const out = new Set<string>();
  for (const t of results) {
    const head = t.id.split(" > ")[0]!.split("::")[0]!.trim();
    if (/[\\/]/.test(head)) out.add(head.replace(/\\/g, "/"));
    else if (/^[\w.]+$/.test(head) && head.includes(".")) out.add(`${head.replace(/\./g, "/")}.py`);
  }
  return [...out];
}

/** Results that name the REQ, or come from one of its test files (probe files included). */
function matching(run: RtmTestResult[], req: string, files: string[]): RtmTestResult[] {
  return run.filter((t) => resultMatches(t.id, req, files));
}

export function renderReport(r: VerificationReport): string {
  const out = [
    `# Verification report`,
    "",
    `Integrated SHA: \`${r.sha}\` · ${r.verdicts.filter((v) => v.verdict === "MET").length}/${r.verdicts.length} MET`,
    "",
    "| REQ | Verdict | Evidence (ran in this verification) | Reason |",
    "|---|---|---|---|",
  ];
  for (const v of r.verdicts)
    out.push(
      `| ${v.req} | ${v.verdict === "MET" ? "✅ MET" : "❌ NOT MET"} | ${v.evidence.join("<br>") || "—"} | ${v.reason.replace(/\|/g, "\\|")} |`,
    );
  if (r.gaps.length) {
    out.push("", "## Gaps → backlog", "");
    for (const g of r.gaps) out.push(`- ${g.req} ${g.title}: ${g.reason}`);
  }
  return out.join("\n");
}
