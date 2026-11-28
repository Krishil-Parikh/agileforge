// P11-02: MET only on evidence that ran; probes for missing/weak coverage; failures and gaps → NOT MET.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "@agileforge/gitops";
import { type RtmTestResult, renderReport, type VerifierPorts, verify } from "../src/index.ts";

function repo() {
  const r = mkdtempSync(join(tmpdir(), "af-ver-"));
  git(r, ["init", "-q"]);
  const c = (f: string, t: string, m: string) => {
    mkdirSync(join(r, f, ".."), { recursive: true });
    writeFileSync(join(r, f), t);
    git(r, ["add", "-A"]);
    git(r, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", m]);
  };
  c("src/a.ts", "x", "feat: a\n\nTask: T-001\nReqs: REQ-001, REQ-002, REQ-003, REQ-004");
  c("qa/acceptance/REQ-001.test.ts", "test('REQ-001 creates')", "test: a\n\nTask: T-901\nReqs: REQ-001");
  c("qa/acceptance/REQ-003.test.ts", "test('REQ-003 smoke')", "test: c\n\nTask: T-903\nReqs: REQ-003");
  c("qa/acceptance/REQ-004.test.ts", "test('REQ-004 x')", "test: d\n\nTask: T-904\nReqs: REQ-004");
  return { r, sha: git(r, ["rev-parse", "HEAD"]) };
}

test("verdicts: covered → MET; no test → probe → MET; weak → probe; failing → NOT MET; gaps listed", async () => {
  const { r, sha } = repo();
  const written: string[] = [];
  let run: RtmTestResult[] = [
    { id: "qa/acceptance/REQ-001.test.ts > REQ-001 creates", status: "passed" },
    { id: "qa/acceptance/REQ-003.test.ts > REQ-003 smoke", status: "passed" },
    { id: "qa/acceptance/REQ-004.test.ts > REQ-004 x", status: "failed", message: "expected 201" },
  ];
  const ports: VerifierPorts = {
    runTests: async () => run,
    writeProbe: (p) => {
      written.push(p.path);
      run = [...run, { id: `${p.path} > probe`, status: "passed" }];
    },
    authorProbe: async (req, why) =>
      req.id === "REQ-002" || why.includes("weak")
        ? { path: `qa/verifier/${req.id}.probe.test.ts`, content: "t" }
        : null,
    // REQ-003's own test is a smoke test: weak until the probe exists.
    judge: async (req, ev) =>
      req.id === "REQ-003" && !ev.tests.some((t) => t.id.includes("probe"))
        ? { covers: false, reason: "smoke test only" }
        : { covers: true, reason: `asserts ${req.acceptance[0]}` },
    readTest: () => "src",
  };
  const rep = await verify({
    repo: r,
    sha,
    requirements: ["REQ-001", "REQ-002", "REQ-003", "REQ-004"].map((id) => ({
      id,
      title: id,
      acceptance: [`${id} ok`],
    })),
    ports,
  });
  const v = Object.fromEntries(rep.verdicts.map((x) => [x.req, x]));
  expect(v["REQ-001"]).toMatchObject({ verdict: "MET", probes: [] });
  expect(v["REQ-002"]).toMatchObject({ verdict: "MET", probes: ["qa/verifier/REQ-002.probe.test.ts"] });
  expect(v["REQ-003"]).toMatchObject({ verdict: "MET", probes: ["qa/verifier/REQ-003.probe.test.ts"] });
  expect(v["REQ-004"]!.verdict).toBe("NOT_MET");
  expect(v["REQ-004"]!.reason).toContain("expected 201");
  for (const x of rep.verdicts.filter((y) => y.verdict === "MET")) expect(x.evidence.length).toBeGreaterThan(0);
  expect(rep.allMet).toBe(false);
  expect(rep.gaps.map((g) => g.req)).toEqual(["REQ-004"]);
  expect(renderReport(rep)).toContain("❌ NOT MET");
});

test("no probe possible → NOT MET with the reason, never MET on say-so", async () => {
  const { r, sha } = repo();
  const rep = await verify({
    repo: r,
    sha,
    requirements: [{ id: "REQ-002", title: "count", acceptance: ["counts"] }],
    ports: {
      runTests: async () => [],
      writeProbe: () => {},
      authorProbe: async () => null,
      judge: async () => ({ covers: true, reason: "dev said so" }),
      readTest: () => null,
    },
  });
  expect(rep.verdicts[0]).toMatchObject({ verdict: "NOT_MET", evidence: [] });
  expect(rep.verdicts[0]!.reason).toContain("no probe test could be written");
});

test("pytest evidence: the judge reads every matching file; an uncollectable probe is dropped, never held against the app", async () => {
  const { r, sha } = repo();
  const read: string[] = [];
  const removed: string[] = [];
  const whys: string[] = [];
  let probes = 0;
  // The real browser test never spells REQ-008 out: it matches by its module name only.
  let run: RtmTestResult[] = [{ id: "tests.test_req_008_ui > test_req_008_flow", status: "passed" }];
  const ports: VerifierPorts = {
    runTests: async () => run,
    writeProbe: (p) => {
      probes++;
      // first probe: broken import → collection failure; second: fine
      run = [
        ...run,
        probes === 1
          ? {
              id: "qa.verifier.test_req_008_probe > qa.verifier.test_req_008_probe",
              status: "failed",
              message: "collection failure",
            }
          : { id: "qa.verifier.test_req_008_probe2 > test_req_008_works", status: "passed" },
      ];
    },
    removeProbe: (p) => {
      removed.push(p);
      run = run.filter((t) => !t.id.startsWith(p.replace(/\.py$/, "").replace(/\//g, ".")));
    },
    authorProbe: async (_req, why) => {
      whys.push(why);
      return {
        path: probes === 0 ? "qa/verifier/test_req_008_probe.py" : "qa/verifier/test_req_008_probe2.py",
        content: "t",
      };
    },
    judge: async (_req, ev) =>
      ev.tests.some((t) => t.id.includes("probe2"))
        ? { covers: true, reason: "ok" }
        : { covers: false, reason: "weak" },
    readTest: (p) => {
      read.push(p);
      return "src";
    },
  };
  const rep = await verify({
    repo: r,
    sha,
    requirements: [{ id: "REQ-008", title: "UI", acceptance: ["works"] }],
    ports,
  });
  expect(read).toContain("tests/test_req_008_ui.py");
  expect(removed).toEqual(["qa/verifier/test_req_008_probe.py"]);
  expect(whys[1]).toContain("could not run");
  expect(rep.verdicts[0]).toMatchObject({ verdict: "MET", probes: ["qa/verifier/test_req_008_probe2.py"] });
});
