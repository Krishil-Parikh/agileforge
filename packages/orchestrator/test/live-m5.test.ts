// M5 live run (plan P8-22): the same kickoff→docs journey on the REAL providers — debaters on Ollama, judge on
// Gemini (instruction §5 rule 6). Skipped in CI and whenever Ollama is unreachable or no Gemini key exists, so
// the recorded e2e-m5 run stays the CI gate for M5.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClusterSchema, RulingSchema } from "@agileforge/agile";
import { createLLM, ModelCatalog, OllamaProvider } from "@agileforge/llm";
import {
  docsDraftRunner,
  ensureRepo,
  kickoffRunner,
  ProjectHub,
  projectState,
  teamFormingRunner,
} from "@agileforge/orchestrator";

const CI = !!process.env.AGILEFORGE_CI || !!process.env.CI;
// Probe through the vendored provider (no hard-coded host) so the boundary rule stays satisfied.
const ollamaUp = !CI && (await new OllamaProvider({ catalog: new ModelCatalog() }).available().catch(() => false));
const geminiKey = !CI && !!(process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY);
const live = ollamaUp && geminiKey;

test.skipIf(!live)(
  "live M5: team proposal + kickoff debate + ruling + three docs on real models",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "af-m5live-"));
    const hub = new ProjectHub(home);
    const rt = hub.create({
      name: "live-m5",
      problemStatement: "A small order tracker: Hono API, Postgres, one React screen.",
      sourceType: "greenfield",
      sourceUri: null,
      workspaceMode: "isolated",
    });
    ensureRepo(rt);
    const llm = createLLM();
    const ac = new AbortController();

    const team = await teamFormingRunner({ llm, autoApprove: true }).run({ rt, signal: ac.signal });
    expect(team.next).toBe("kickoff");

    const ko = await kickoffRunner({ llm }).run({ rt, signal: ac.signal });
    expect(ko.next).toBe("docs_draft");
    const turns = JSON.parse(rt.repos.a2aTasks.require("mtg-kickoff").messages_json) as {
      key: string;
      speaker: string;
      text: string;
    }[];
    const cluster = turns.find((t) => t.key.includes("/cluster/"));
    expect(cluster).toBeTruthy();
    const questions = ClusterSchema.parse(JSON.parse(cluster!.text)).questions;
    expect(questions.length).toBeGreaterThan(0);
    expect(questions.length).toBeLessThanOrEqual(7);
    const ruling = RulingSchema.parse(JSON.parse(turns.find((t) => t.speaker === "judge")!.text));
    expect(ruling.decisions.length).toBe(questions.length);
    for (const d of ruling.decisions) expect(d.confidence).toBeGreaterThanOrEqual(0);

    const docs = await docsDraftRunner({ llm }).run({ rt, signal: ac.signal });
    expect(docs.next).toBe("sme_review");
    expect(projectState(rt).project.phase).toBe("sme_review");
    const prd = readFileSync(join(rt.project.repo_path, ".team-memory", "docs", "PRD.md"), "utf8");
    expect(prd).toMatch(/## Requirements/);
    expect(prd).toMatch(/REQ-\d{3}/);
  },
  1_800_000,
);
