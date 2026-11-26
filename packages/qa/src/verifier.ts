// Verifier (TA §19.2; plan P11-02). For each REQ: collect evidence (RTM rows), run the tests on the final integrated
// SHA, write a probe test when none exists (or the judge calls the coverage weak), judge whether a passing test
// actually covers the acceptance criteria, and mark MET / NOT MET. "The verifier never accepts 'the developer said
// it's done'": every verdict cites a test that ran in this verification. Gaps become backlog items.
// The model-backed steps (probe author, judge) and the test runner are injected: `qa` stays LLM-free (§6.3).
import { buildRtm, type RtmRow, type RtmTestResult } from "./rtm.ts";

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
      if (mine.length) {
        const sources = [...row.testFiles, ...(probes.get(req.id) ?? [])]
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
      if (attempt >= MAX_PROBES_PER_REQ) {
        verdict = "NOT_MET";
        reason = `${why} (no adequate test after ${MAX_PROBES_PER_REQ} probe(s))`;
        break;
      }
      const probe = await ports.authorProbe(req, why, row.testFiles);
      if (!probe) {
        verdict = "NOT_MET";
        reason = `${why}; no probe test could be written`;
        break;
      }
      ports.writeProbe(probe);
      probes.set(req.id, [...(probes.get(req.id) ?? []), probe.path]);
      run = await ports.runTests(); // probes run with the whole suite on the same SHA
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

/** Results that name the REQ, or come from one of its test files (probe files included). */
function matching(run: RtmTestResult[], req: string, files: string[]): RtmTestResult[] {
  return run.filter(
    (t) => t.id.includes(req) || files.some((f) => t.id.includes(f) || t.id.includes(f.replace(/\.[^.]+$/, ""))),
  );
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
