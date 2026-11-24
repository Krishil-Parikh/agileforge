// M5 exit demo, recorded/fake run (plan P8-22, TA §28): problem → team forming (approve) → kickoff debate +
// judge → PRD/TA/DESIGN with valid Mermaid → consistency clean → comment / request-changes / approve loop →
// sme_docs_approved checkpoint → sprint_planning. Runs entirely on a purpose-routed fake provider (no network);
// the live Ollama/Gemini companion is live-m5.test.ts.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient, type ProjectState } from "@agileforge/events";
import type { Provider, ProviderStreamRequest, StreamEvent } from "@agileforge/llm";
import {
  createKeyStore,
  createLLM,
  fake,
  loadLLMConfig,
  ModelCatalog,
  PROFILES,
  ProviderRegistry,
} from "@agileforge/llm";
import { startDaemon } from "../src/index.ts";

const HEAD = (names: string[]) => names.map((h) => `## ${h}\ncontent here`).join("\n");
const PRD_DOC = `# PRD
${HEAD(["Problem", "Users", "Goals", "Requirements", "Non-goals", "Success metrics"])}
### REQ-001: Place order
A customer places an order.
Acceptance criteria:
- order id returned
## Requirements detail
REQ-001 is the first requirement.`;
const TA_DOC = `# TECHNICAL_APPROACH
## Architecture
\`\`\`mermaid
flowchart LR
  UI[Web] --> API[Hono]
  API --> DB[(Postgres)]
\`\`\`
## Components
### api
hono server, owns orders.
## Database schema
\`\`\`sql
CREATE TABLE orders (id TEXT PRIMARY KEY);
\`\`\`
## APIs
\`\`\`yaml
openapi: 3.0.0
paths:
  /orders:
    post: {}
\`\`\`
## Data flows
\`\`\`mermaid
sequenceDiagram
  participant U
  participant A
  U->>A: POST /orders
\`\`\`
## Infrastructure
docker.
## Risks
none.
## Requirement mapping
| REQ | Component |
| REQ-001 | api |`;
const DESIGN_DOC = `# DESIGN
## ER diagram
\`\`\`mermaid
erDiagram
  ORDERS ||--o{ ORDER_ITEMS : has
\`\`\`
## Flows
\`\`\`mermaid
flowchart TD
  Home --> Create
\`\`\`
## Sequences
\`\`\`mermaid
sequenceDiagram
  participant U
  participant A
  U->>A: POST /orders
\`\`\`
## Screens
### Home
empty / loading / error / populated.
## Requirement mapping
| REQ | Screen |
| REQ-001 | Home |`;

// ORDERS entity must exist in the DDL for consistency; add the table to TA.
const TA_DOC_FULL = TA_DOC.replace(
  "CREATE TABLE orders (id TEXT PRIMARY KEY);",
  "CREATE TABLE orders (id TEXT PRIMARY KEY);\nCREATE TABLE order_items (id TEXT);",
);

const CLUSTER = JSON.stringify({
  questions: [{ id: "q1", question: "Which database?", options: ["postgres", "sqlite"], proposed_by: [] }],
  agreed: ["monorepo layout"],
});
const RULING = JSON.stringify({
  decisions: [
    { question_id: "q1", decision: "postgres", rationale: "repo uses postgres", confidence: 0.9, dissent: [] },
  ],
  summary: "boring wins",
});

/** Provider whose answers depend on attribution.purpose — order-independent, so the recorded run is stable. */
class PurposeFake implements Provider {
  readonly id = "fake";
  readonly requests: ProviderStreamRequest[] = [];
  supports(model: { provider: string }): boolean {
    return model.provider === "fake";
  }
  async available(): Promise<boolean> {
    return true;
  }
  async listModels(): Promise<string[]> {
    return ["fake-model"];
  }
  private answer(req: ProviderStreamRequest): string {
    const purpose = req.attribution?.purpose ?? "";
    const prompt = JSON.stringify(req.messages ?? "");
    if (purpose === "complexity_score") return JSON.stringify({ layers: ["ui", "api", "db"], integrations: [] });
    if (purpose === "ack") return "Position: understood — biggest risk is schema drift file:src/db.ts";
    if (purpose === "proposal" || purpose === "proposal-evidence")
      return "Postgres backend, Hono API. Evidence file:src/db.ts memory:m1";
    if (purpose === "critique" || purpose === "critique-evidence")
      return "Position: postgres — proven at scale file:src/db.ts";
    if (purpose === "cluster") return CLUSTER;
    if (purpose === "ruling") return RULING;
    if (purpose.includes("doc-prd") || purpose === "docs_PRD") return PRD_DOC;
    if (purpose.includes("doc-ta") || purpose === "docs_TA") return TA_DOC_FULL;
    if (purpose.includes("doc-design") || purpose === "docs_DESIGN") return DESIGN_DOC;
    if (purpose.includes("doc-mermaid-fix")) return "flowchart LR\n  A-->B";
    if (purpose.includes("doc-consistency"))
      return prompt.includes("TECHNICAL") ? TA_DOC_FULL : prompt.includes("DESIGN") ? DESIGN_DOC : PRD_DOC;
    return "ok";
  }
  async *stream(req: ProviderStreamRequest): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    for (const ev of fake.text(this.answer(req))) yield ev;
  }
}

const provider = new PurposeFake();
const base = loadLLMConfig({ home: "/nonexistent" });
const home = mkdtempSync(join(tmpdir(), "af-m5-"));
const profiles = Object.fromEntries(
  PROFILES.map((p) => [p, { primary: { provider: "fake", model: "fake-model" }, fallbacks: [] }]),
);
const d = await startDaemon({
  home,
  register: false,
  llm: () =>
    createLLM({
      registry: new ProviderRegistry().register(provider),
      keys: createKeyStore({ env: {}, path: "/nonexistent" }),
      catalog: new ModelCatalog(),
      config: { ...base, profiles },
    }),
});
afterAll(() => d.stop());
const api = new DaemonClient({ url: d.info.url, token: d.info.token });

async function until<T>(fn: () => Promise<T | undefined | false>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => undefined);
    if (v) return v as T;
    await Bun.sleep(80);
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("M5 recorded: kickoff debate → three consistent docs → review loop → sme_docs_approved", async () => {
  const p = await api.post<{ id: string }>("/projects", {
    name: "orders-m5",
    problemStatement: "An order tracker with a Hono API, a web UI and Postgres storage.",
    source: { type: "greenfield" },
    constraints: "constraint:C-1 no external SaaS",
  });
  await api.post(`/projects/${p.id}/start`, {});

  // 1 — team proposal waits for the SME.
  const team = await until(
    () =>
      api
        .get<{ roster: { seats: { role: string }[] }; approved: boolean }>(`/projects/${p.id}/team`)
        .then((t) => (t.roster.seats.length ? t : undefined)),
    30_000,
    "team proposal",
  );
  expect(team.approved).toBe(false);
  await api.post(`/projects/${p.id}/team`, { action: "add_developer" });
  const team2 = await api.get<{ roster: { seats: { role: string }[] } }>(`/projects/${p.id}/team`);
  expect(team2.roster.seats.filter((s) => s.role === "developer").length).toBe(
    team.roster.seats.filter((s) => s.role === "developer").length + 1,
  );
  await api.post(`/projects/${p.id}/team`, { action: "approve" });

  // 2 — kickoff + docs draft run on the fake provider.
  const st = await until(
    () =>
      api.get<ProjectState>(`/projects/${p.id}/state`).then((s) => (s.project.phase === "sme_review" ? s : undefined)),
    120_000,
    "sme_review phase",
  );
  expect(st.project.phase).toBe("sme_review");

  // 3 — meeting thread + ADRs exist; documents are valid: mermaid ticks clean, consistency clean, REQ coverage.
  const meeting = await api.get<{ turns: { key: string }[]; participants: string[] }>(
    `/projects/${p.id}/meetings/kickoff`,
  );
  expect(meeting.turns.some((t) => t.key.startsWith("2/cluster/"))).toBe(true);
  for (const kind of ["PRD", "TA", "DESIGN"] as const) {
    const doc = await api.get<{
      content: string;
      approved: boolean;
      consistency: unknown[];
      mermaid: { problems: unknown[] };
    }>(`/projects/${p.id}/documents/${kind}`);
    expect(doc.mermaid.problems).toEqual([]);
    expect(doc.consistency).toEqual([]);
    expect(doc.content).toContain("REQ-001");
  }

  // 4 — comment + request-changes reopens drafting; the revision pass resolves the comment and bumps versions.
  const cm = await api.post<{ id: string }>(`/projects/${p.id}/documents/TA/review`, {
    action: "comment",
    section: "Risks",
    text: "name the backup risk",
  });
  expect(cm.id).toBeTruthy();
  const v1 = (await api.get<{ version: number }>(`/projects/${p.id}/documents/TA`)).version;
  await api.post(`/projects/${p.id}/documents/TA/review`, { action: "request-changes", text: "see comment" });
  await until(
    async () => {
      const s = await api.get<ProjectState>(`/projects/${p.id}/state`);
      if (s.project.phase !== "sme_review") return undefined;
      const ta = await api.get<{ version: number }>(`/projects/${p.id}/documents/TA`);
      return ta.version > v1 ? true : undefined;
    },
    120_000,
    "revision pass back at sme_review with a new TA version",
  );

  // 5 — approve all three → lock + checkpoint.
  for (const kind of ["PRD", "TA", "DESIGN"]) {
    const ap = await api.post<{ allApproved: boolean; checkpoint: string | null }>(
      `/projects/${p.id}/documents/${kind}/review`,
      { action: "approve" },
    );
    if (kind === "DESIGN") {
      expect(ap.allApproved).toBe(true);
      expect(ap.checkpoint).toBeTruthy();
    }
  }
  const final = await until(
    () =>
      api
        .get<ProjectState>(`/projects/${p.id}/state`)
        .then((s) => (s.project.phase === "sprint_planning" ? s : undefined)),
    60_000,
    "sprint_planning after approvals",
  );
  expect(final.project.phase).toBe("sprint_planning");
  expect(final.checkpoints.map((c) => c.kind)).toContain("sme_docs_approved");
  expect(final.checkpoints.map((c) => c.kind)).toContain("post_kickoff_debate");
  expect(provider.requests.length).toBeGreaterThan(10);
}, 240_000);
