// P11-11/12: verdict + budget lines for screens 14 and 19.
import { expect, test } from "bun:test";
import { budgetLine } from "../src/screens/Oversight.tsx";
import { verdictLine } from "../src/screens/QAScreen.tsx";

test("verdict line: unverified, all MET, gaps", () => {
  expect(verdictLine(null)).toStartWith("not verified yet");
  const rtm = [
    { req: "REQ-001", tasks: ["T-1"], testFiles: ["a"], status: "passing" as const },
    { req: "REQ-002", tasks: ["T-2"], testFiles: [], status: "untested" as const },
  ];
  expect(
    verdictLine({
      integratedSha: "abc",
      rtm,
      reviewFlags: [],
      verification: { sha: "abcdef12", allMet: true, gaps: [] },
    }),
  ).toBe("ALL MET (2/2) at abcdef1");
  expect(
    verdictLine({
      integratedSha: "abc",
      rtm,
      reviewFlags: [],
      verification: { sha: "abcdef12", allMet: false, gaps: [{ req: "REQ-002", reason: "no test" }] },
    }),
  ).toBe("1 NOT MET at abcdef1: REQ-002");
});

test("budget line shows calls and spend against the sprint budget", () => {
  expect(budgetLine({ calls: [], alerts: [], usage: { calls: 2, usd: 0.5 }, budget: { calls: 6, usd: 10 } })).toContain(
    "2/6 calls",
  );
});
