// Verifying phase runner (TA §19.2, §11; plan P11-03). On the final integrated SHA, in a dedicated verifier
// worktree (never on integrated itself): run the suite, build the RTM, and let qa/verifier decide MET / NOT MET per
// PRD requirement — probe tests are authored by the `dev` profile into qa/verifier/, coverage is judged by the
// `judge` profile. The report and RTM land in .team-memory/. All MET → `merge_to_main` approval → fast-forward the
// default branch → completed. Any NOT MET → the gaps become backlog items → next sprint.
// The pre_verification and completed checkpoints are taken by the lifecycle transitions (lifecycle.ts).
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Backlog, flattenTasks } from "@agileforge/agile";
import { extractRequirements, getDoc } from "@agileforge/docs";
import { addWorktree, defaultBranch, gitRaw, INTEGRATED, revParse, worktreeDir } from "@agileforge/gitops";
import type { LLMClient } from "@agileforge/llm";
import {
  buildRtm,
  type RequirementSpec,
  renderReport,
  renderRtm,
  runSuite,
  type VerificationReport,
  verify,
} from "@agileforge/qa";
import { z } from "zod";
import { requestApproval } from "./approvals.ts";
import { docsFs } from "./docs-phase.ts";
import type { ProjectRuntime } from "./hub.ts";
import { vaultDir } from "./ingesting.ts";
import type { PhaseOutcome, PhaseRunner } from "./lifecycle.ts";
import { readProjectInput, writeProjectInput } from "./team.ts";

export const VERIFIER_ID = "verifier-01";
export const PROBE_DIR = "qa/verifier";

const ProbeSchema = z.object({
  path: z.string().min(3),
  content: z.string().min(10),
});
const JudgeSchema = z.object({ covers: z.boolean(), reason: z.string().min(3) });

interface StoredVerification {
  sha: string;
  allMet: boolean;
  gaps: VerificationReport["gaps"];
  approvalId?: string;
  at: number;
}

export interface VerifyingDeps {
  llm: LLMClient;
  /** Override the suite command (tests). Default: the project's detected runner. */
  testCommand?: string;
  /** `/verify` on demand: write the report + RTM only — no merge_to_main approval, no backlog gaps, no transition. */
  reportOnly?: boolean;
}

const say = (text: string) => [{ role: "user" as const, content: [{ type: "text" as const, text }] }];

export function verifyingRunner(deps: VerifyingDeps): PhaseRunner {
  return {
    phase: "verifying",
    async run({ rt, signal }): Promise<PhaseOutcome> {
      const repo = rt.project.repo_path;
      const sha = revParse(repo, INTEGRATED);
      const prev = readProjectInput<StoredVerification | null>(rt, "verification", null);

      // Already verified this SHA and all MET: we are waiting on (or acting on) the merge_to_main approval.
      if (!deps.reportOnly && prev && prev.sha === sha && prev.allMet) return mergeToMain(rt, prev);

      const reqs: RequirementSpec[] = extractRequirements(getDoc(docsFs(rt), "PRD.md") ?? "").map((r) => ({
        id: r.id,
        title: r.title,
        acceptance: r.criteria.map((c) => c.replace(/^\s*[-*]\s+/, "")),
      }));
      if (!reqs.length) return { detail: "no PRD requirements to verify" };

      const wt = addWorktree(repo, worktreeDir(repo, VERIFIER_ID), "af/verify", sha).path;
      gitRaw(wt, ["reset", "-q", "--hard", sha]);
      gitRaw(wt, ["clean", "-fdq"]);
      const files = gitRaw(wt, ["ls-files"]).out.split(/\r?\n/).filter(Boolean).slice(0, 200);
      const attribution = (purpose: string) => ({ projectId: rt.id, agentId: VERIFIER_ID, purpose });

      const report = await verify({
        repo,
        sha,
        requirements: reqs,
        ports: {
          runTests: async () =>
            (await runSuite(wt, { ...(deps.testCommand ? { override: deps.testCommand } : {}), signal })).tests.map(
              (t) => ({ id: t.id, status: t.status, ...(t.message ? { message: t.message } : {}) }),
            ),
          writeProbe: (p) => {
            const to = join(wt, p.path);
            mkdirSync(dirname(to), { recursive: true });
            writeFileSync(to, p.content, "utf8");
          },
          removeProbe: (p) => {
            try {
              rmSync(join(wt, p), { force: true });
            } catch {}
          },
          readTest: (p) => {
            try {
              return readFileSync(join(wt, p), "utf8").slice(0, 6000);
            } catch {
              return null;
            }
          },
          authorProbe: async (req, why, existing) => {
            const r = await deps.llm
              .structured(
                {
                  profile: "dev",
                  maxOutputTokens: 3000,
                  attribution: attribution("verifier_probe"),
                  messages: say(
                    `You are the VERIFIER. Write ONE probe test that checks requirement "${req.id}: ${req.title}" ` +
                      `against the code as it is (do not change any source).\nWhy a probe is needed: ${why}\n` +
                      `Acceptance criteria:\n${req.acceptance.map((a) => `- ${a}`).join("\n")}\n` +
                      `Existing tests for it: ${existing.join(", ") || "none"}\n${existingSources(wt, existing)}` +
                      `Repository files:\n${files.join("\n")}\n\n` +
                      "Use exactly the imports, fixtures and routes the existing tests above use; do not guess APIs. " +
                      `Use the project's own test framework, in-process (e.g. FastAPI's TestClient, supertest): no server ` +
                      `is running, so never call localhost or start one. The test name must contain "${req.id}". ` +
                      `The path must be under ${PROBE_DIR}/. Return the file path and full content.`,
                  ),
                },
                ProbeSchema,
              )
              .catch(() => null);
            if (!r) return null;
            const path = r.value.path.replace(/\\/g, "/").replace(/^\/+/, "");
            // Probes only ever go into the verifier's own folder.
            return path.startsWith(`${PROBE_DIR}/`) && !path.includes("..") ? { path, content: r.value.content } : null;
          },
          judge: async (req, ev) => {
            const r = await deps.llm
              .structured(
                {
                  profile: "judge",
                  maxOutputTokens: 800,
                  attribution: attribution("verifier_judge"),
                  messages: say(
                    `Requirement ${req.id}: ${req.title}\nAcceptance criteria:\n${req.acceptance.map((a) => `- ${a}`).join("\n")}\n\n` +
                      `These tests PASSED on the final integrated build:\n${ev.tests.map((t) => `- ${t.id}`).join("\n")}\n\n` +
                      `Test sources:\n${ev.sources.map((s) => `"""\n${s}\n"""`).join("\n")}\n\n` +
                      "Do these tests actually exercise EVERY acceptance criterion (not just that code exists)? " +
                      "covers=true only if each criterion is asserted against the application AS SHIPPED. A test " +
                      "that changes the application under test to make a criterion pass (mounting routes or static " +
                      "files, monkeypatching the code path being verified) or that only checks source files contain " +
                      "certain strings does NOT cover that criterion. Give a one-sentence reason.",
                    // Live run: REQ-008 "serving / returns the SPA" was judged MET from a test that mounted the
                    // frontend inside its own fixture, while the real app answered GET / with 404.
                  ),
                },
                JudgeSchema,
              )
              .catch(() => null);
            return r ? r.value : { covers: false, reason: "judge unavailable" };
          },
        },
      });

      const rtm = buildRtm({ repo, ref: sha, reqIds: reqs.map((r) => r.id) });
      mkdirSync(vaultDir(rt), { recursive: true });
      writeFileSync(join(vaultDir(rt), "verification.md"), renderReport(report), "utf8");
      writeFileSync(join(vaultDir(rt), "rtm.md"), `# RTM\n\n${renderRtm(rtm)}\n`, "utf8");
      rt.tx(() =>
        rt.emit({
          type: "qa.run_completed",
          agentId: VERIFIER_ID,
          payload: {
            runId: `verify-${sha.slice(0, 7)}`,
            target: sha,
            passed: report.verdicts.filter((v) => v.verdict === "MET").length,
            failed: report.gaps.length,
            durationMs: 0,
          },
        }),
      );
      if (deps.reportOnly)
        return {
          detail: `verification report written: ${report.gaps.length ? `${report.gaps.length} NOT MET` : "all MET"}`,
        };
      const stored: StoredVerification = { sha, allMet: report.allMet, gaps: report.gaps, at: Date.now() };
      writeProjectInput(rt, "verification", stored);
      if (report.allMet) return mergeToMain(rt, stored);

      addGapsToBacklog(rt, report, sha);
      return { next: "sprint_planning", detail: `${report.gaps.length} requirement(s) NOT MET → backlog` };
    },
  };
}

/** NOT MET requirements become backlog tasks (one per gap) in a "Verification gaps" epic. */
export function addGapsToBacklog(rt: ProjectRuntime, report: VerificationReport, sha: string): string[] {
  const backlog = readProjectInput<Backlog | null>(rt, "backlog", null) ?? { epics: [] };
  const used = new Set(flattenTasks(backlog).map((t) => t.id));
  for (const t of rt.repos.tasks.where({ project_id: rt.id })) used.add(t.id);
  let n = 800;
  const nextId = () => {
    while (used.has(`T-${n}`)) n++;
    used.add(`T-${n}`);
    return `T-${n}`;
  };
  const ids: string[] = [];
  const epicId = `E-verify-${sha.slice(0, 7)}`;
  if (backlog.epics.some((e) => e.id === epicId)) return ids; // already added for this SHA
  const tasks = report.gaps.map((g) => {
    const id = nextId();
    ids.push(id);
    return {
      id,
      title: `Close gap ${g.req}: ${g.title}`.slice(0, 80),
      req_ids: [g.req],
      lane: "fullstack" as const,
      depends_on: [],
      contracts: [],
      allowed_paths: [],
      acceptance: [`${g.req} verified MET (verifier: ${g.reason.slice(0, 160)})`],
      estimate: "M" as const,
    };
  });
  backlog.epics.push({
    id: epicId,
    title: `Verification gaps @ ${sha.slice(0, 7)}`,
    stories: [
      {
        id: `S-verify-${sha.slice(0, 7)}`,
        title: "Requirements the verifier marked NOT MET",
        req_ids: report.gaps.map((g) => g.req),
        tasks,
      },
    ],
  } as Backlog["epics"][number]);
  writeProjectInput(rt, "backlog", backlog);
  return ids;
}

/** All MET: ask once (merge_to_main), then fast-forward the default branch to integrated and complete. */
function mergeToMain(rt: ProjectRuntime, v: StoredVerification): PhaseOutcome {
  const repo = rt.project.repo_path;
  const main = defaultBranch(repo);
  let approvalId = v.approvalId;
  if (!approvalId) {
    approvalId = requestApproval(rt, {
      kind: "merge_to_main",
      title: `All requirements MET at ${v.sha.slice(0, 7)} — fast-forward ${main} to integrated?`,
      payload: {
        why: "The verifier marked every PRD requirement MET on evidence that ran (.team-memory/verification.md).",
        command: `git merge --ff-only ${INTEGRATED}  (on ${main})`,
        reversible: true,
        evidence: [".team-memory/verification.md", ".team-memory/rtm.md"],
      },
      agentId: null,
      dedupeKey: `verify:${v.sha}`,
    }).id;
    writeProjectInput(rt, "verification", { ...v, approvalId });
  }
  const a = rt.repos.approvals.require(approvalId);
  if (a.status === "pending") return { detail: "all MET — awaiting merge_to_main approval" };
  if (a.status !== "approved") return { next: "completed", detail: `all MET; ${main} left as is (${a.status})` };
  const cur = gitRaw(repo, ["rev-parse", "--abbrev-ref", "HEAD"]).out.trim();
  const r = cur === main ? fastForwardCheckout(repo) : gitRaw(repo, ["fetch", "-q", ".", `${INTEGRATED}:${main}`]); // ff-only ref update when not checked out
  if (r.code !== 0) {
    rt.tx(() =>
      rt.emit({
        type: "supervisor.alert",
        payload: {
          detector: "merge_to_main",
          severity: "warn",
          message: `fast-forward of ${main} failed: ${(r.err || r.out).trim().slice(0, 300)}`,
        },
      }),
    );
    return { detail: `merge_to_main approved but the fast-forward failed — see the alert` };
  }
  return { next: "completed", detail: `${main} fast-forwarded to ${v.sha.slice(0, 7)}` };
}

/**
 * Fast-forward the checked-out default branch to integrated. The daemon keeps its live team memory in this checkout
 * (untracked there, tracked on integrated), which makes a plain `merge --ff-only` refuse to overwrite it. Those files
 * are moved aside, the branch is fast-forwarded, and the live copies are put back on top — identical ones end up
 * clean, newer ones show as local modifications. Nothing the daemon wrote is lost.
 */
function fastForwardCheckout(repo: string) {
  const lines = (out: string) => out.split(/\r?\n/).filter(Boolean);
  const tracked = new Set(lines(gitRaw(repo, ["ls-tree", "-r", "--name-only", INTEGRATED]).out));
  const clash = lines(gitRaw(repo, ["ls-files", "--others", "--exclude-standard"]).out).filter((f) => tracked.has(f));
  const aside = mkdtempSync(join(tmpdir(), "af-ff-"));
  for (const f of clash) {
    const to = join(aside, f);
    mkdirSync(dirname(to), { recursive: true });
    renameSync(join(repo, f), to);
  }
  const r = gitRaw(repo, ["merge", "--ff-only", "-q", INTEGRATED]);
  for (const f of clash) {
    const from = join(aside, f);
    if (r.code === 0) copyFileSync(from, join(repo, f));
    else {
      mkdirSync(dirname(join(repo, f)), { recursive: true });
      renameSync(from, join(repo, f)); // merge refused: put everything back exactly as it was
    }
  }
  rmSync(aside, { recursive: true, force: true });
  return r;
}

/**
 * The existing tests' code for the probe author (live run: given only file names it guessed SQLAlchemy and /api/...
 * in a sqlite3 app with /books routes, and the probe could not even be collected).
 */
function existingSources(wt: string, files: readonly string[]): string {
  const out: string[] = [];
  for (const f of files.slice(0, 3)) {
    try {
      out.push(`--- ${f}\n${readFileSync(join(wt, f), "utf8").slice(0, 5000)}`);
    } catch {}
  }
  return out.length ? `Existing test code:\n${out.join("\n")}\n\n` : "";
}
