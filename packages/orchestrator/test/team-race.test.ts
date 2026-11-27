// Regression (found on a live run): a slow LLM complexity step finished after the SME approved the roster that
// GET /team had already proposed, and overwrote it with approved: false — the project sat in team_forming.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectHub } from "../src/hub.ts";
import { proposeTeam, readProjectInput, type TeamProposal, writeProjectInput } from "../src/team.ts";

test("an approval made while the LLM step runs survives; concurrent callers share one computation", async () => {
  const hub = new ProjectHub(mkdtempSync(join(tmpdir(), "af-race-")));
  const rt = hub.create({
    name: "race",
    problemStatement: "a FastAPI + SQLite book tracker with an HTML page",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const llm = {
    structured: async () => {
      calls++;
      await gate; // the slow model
      return { value: { layers: ["ui", "api", "db"], integrations: [] } };
    },
  } as never;

  const runner = proposeTeam(rt, { llm }); // the lifecycle's call, waiting on the LLM
  const viaApi = proposeTeam(rt); // GET /team arriving meanwhile shares it
  await Bun.sleep(10);
  expect(calls).toBe(1);
  // The SME approves a proposal stored meanwhile (e.g. by a previous daemon process).
  const stored = readProjectInput<TeamProposal | null>(rt, "team_proposal", null);
  expect(stored).toBeNull();
  writeProjectInput(rt, "team_proposal", {
    complexity: { score: 2 },
    roster: { seats: [], developers: 1, maxParallel: 1 },
    approved: true,
    edits: [],
  });
  release();
  const [a, b] = await Promise.all([runner, viaApi]);
  expect(a.approved).toBe(true);
  expect(b).toBe(a);
  expect(readProjectInput<TeamProposal | null>(rt, "team_proposal", null)!.approved).toBe(true);
}, 30_000);
