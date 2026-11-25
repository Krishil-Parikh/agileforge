// M6 exit demo, recorded (plan P9-19; TA §28): a 2-sprint project with 1 dev + QA on the real daemon +
// real worker processes, driven by a turn-scripted fake provider (orchestrator calls route by
// attribution.purpose; worker loop calls, which use purpose "agent_turn", by agentId + a per-task step
// counter). Proves: two sprint-plan approvals, dev+QA tasks merging through the candidate gate, the
// standup/review/retro docs landing under .team-memory/sprints/, and `integrated` never moving on a red
// run (every qa.run_completed has zero failures). The live Ollama/Gemini companion is live-m5.test.ts.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient, type ProjectState, type ProjectSummary } from "@agileforge/events";
import type { Provider, ProviderStreamRequest, StreamEvent } from "@agileforge/llm";
import { createKeyStore, createLLM, fake, loadLLMConfig, ModelCatalog, ProviderRegistry } from "@agileforge/llm";
import { startDaemon } from "../src/index.ts";

const HEAD = (names: string[]) => names.map((h) => `## ${h}\ncontent`).join("\n");
const PRD_DOC = `# PRD\n${HEAD(["Problem", "Users", "Goals", "Requirements", "Non-goals", "Success metrics"])}\n### REQ-001: Place order\nA user places an order.\nAcceptance criteria:\n- POST /orders returns 201\n### REQ-002: Count orders\nAcceptance criteria:\n- countOrders returns a number`;
const TA_DOC = `# TA\n${HEAD(["Architecture", "Components", "Database schema", "APIs", "Data flows", "Infrastructure", "Risks", "Requirement mapping"])}\nREQ-001 | api\nREQ-002 | api\n\`\`\`sql\nCREATE TABLE orders (id TEXT);\nCREATE TABLE order_items (id TEXT);\n\`\`\`\n\`\`\`yaml\nopenapi: 3.0.0\npaths:\n  /orders:\n    post: {}\n\`\`\`\n\`\`\`mermaid\nflowchart LR\n  UI-->API\n\`\`\``;
const DESIGN_DOC = `# DESIGN\n${HEAD(["ER diagram", "Flows", "Sequences", "Screens", "Requirement mapping"])}\n\`\`\`mermaid\nerDiagram\n  ORDERS ||--o{ ORDER_ITEMS : has\n\`\`\`\n\`\`\`mermaid\nflowchart TD\n  Home-->Create\n\`\`\`\n\`\`\`mermaid\nsequenceDiagram\n  participant U\n  U->>U: ping\n\`\`\`\nREQ-001 | Home\nREQ-002 | Home`;
const BACKLOG = {
  epics: [
    {
      id: "E-1",
      title: "Orders CLI",
      stories: [
        {
          id: "S-1",
          title: "core",
          req_ids: ["REQ-001", "REQ-002"],
          tasks: [
            {
              id: "T-001",
              title: "create order fn",
              req_ids: ["REQ-001"],
              lane: "backend",
              depends_on: [],
              contracts: [],
              allowed_paths: ["src/**", "test/**"],
              acceptance: ["createOrder returns 201"],
              estimate: "M",
            },
            {
              id: "T-002",
              title: "count orders fn",
              req_ids: ["REQ-002"],
              lane: "backend",
              depends_on: ["T-001"],
              contracts: [],
              allowed_paths: ["src/**", "test/**"],
              acceptance: ["countOrders returns a number"],
              estimate: "M",
            },
          ],
        },
      ],
    },
  ],
};
const CLUSTER = {
  questions: [{ id: "q1", question: "Which storage?", options: ["json-file", "sqlite"], proposed_by: [] }],
  agreed: [],
};
const RULING = {
  decisions: [{ question_id: "q1", decision: "json-file", rationale: "CLI scope", confidence: 0.9, dissent: [] }],
  summary: "keep it simple",
};

const SRC1 = "export const createOrder = () => 201;\nexport const listOrders = (): string[] => [];\n";
const UNIT1 =
  'import { expect, test } from "bun:test";\nimport { createOrder, listOrders } from "../src/orders.ts";\ntest("create", () => expect(createOrder()).toBe(201));\ntest("list", () => expect(listOrders()).toEqual([]));\n';
const SRC2 = "export const countOrders = (): number => 0;\n";
const UNIT2 =
  'import { expect, test } from "bun:test";\nimport { countOrders } from "../src/counts.ts";\ntest("count", () => expect(countOrders()).toBe(0));\n';

/** Provider whose answers depend on attribution: purpose-routed for the orchestrator, step-routed for workers. */
class M6Provider implements Provider {
  readonly id = "fake";
  private steps = new Map<string, number>();
  readonly requests: ProviderStreamRequest[] = [];
  supports(m: { provider: string }): boolean {
    return m.provider === "fake";
  }
  async available(): Promise<boolean> {
    return true;
  }
  async listModels(): Promise<string[]> {
    return ["fake-model"];
  }
  private next(key: string): number {
    const n = this.steps.get(key) ?? 0;
    this.steps.set(key, n + 1);
    return n;
  }
  private answer(req: ProviderStreamRequest): StreamEvent[] {
    const purpose = req.attribution.purpose;
    const agent = req.attribution.agentId;
    // Worker harness turns: purpose is always "agent_turn" (packages/harness/loop.ts).
    if (purpose === "agent_turn" && req.attribution.taskId) {
      if (agent === "qa-01") {
        const taskId = String(req.attribution.taskId);
        // The task card names the requirement ("Acceptance tests for REQ-001"); derive it from the prompt, not the task id.
        const m = /REQ-(\d{3})/.exec(JSON.stringify(req.messages));
        const reqId = m ? `REQ-${m[1]}` : "REQ-001";
        const mod = reqId.endsWith("001") ? "orders" : "counts";
        const fn = reqId.endsWith("001") ? "createOrder" : "countOrders";
        const assertion = reqId.endsWith("001") ? "expect(createOrder()).toBe(201)" : "expect(countOrders()).toBe(0)";
        const body = `import { expect, test } from "bun:test";\nimport { ${fn} } from "../../src/${mod}.ts";\ntest("${reqId} ${fn} behaviour", () => ${assertion});\n`;
        const n = this.next(`qa:${taskId}`);
        return n === 0
          ? fake.toolCall("write", { path: `qa/acceptance/${reqId}.test.ts`, content: body }, `qw${n}`)
          : n === 1
            ? fake.toolCall("run_tests", { command: "bun test" }, `qr${n}`)
            : n === 2
              ? fake.toolCall("git_commit", { type: "test", summary: `acceptance ${reqId}`, reqs: [reqId] }, `qc${n}`)
              : fake.text("acceptance lane green");
      }
      const dev = req.attribution.taskId?.endsWith("002") ? "2" : "1";
      const n = this.next(`dev:${req.attribution.taskId}`);
      return n === 0
        ? fake.toolCall(
            "write",
            { path: `src/${dev === "2" ? "counts" : "orders"}.ts`, content: dev === "2" ? SRC2 : SRC1 },
            `dw${n}`,
          )
        : n === 1
          ? fake.toolCall(
              "write",
              { path: `test/${dev === "2" ? "counts" : "orders"}.test.ts`, content: dev === "2" ? UNIT2 : UNIT1 },
              `dw${n}`,
            )
          : n === 2
            ? fake.toolCall("run_tests", { command: "bun test" }, `dr${n}`)
            : n === 3
              ? fake.toolCall(
                  "git_commit",
                  { type: "feat", summary: `orders fns ${dev}`, reqs: [`REQ-00${dev}`] },
                  `dc${n}`,
                )
              : fake.text("task complete: functions + tests green");
    }
    switch (purpose) {
      case "complexity_score":
        return fake.text(JSON.stringify({ layers: ["api"], integrations: [] }));
      case "ack":
        return fake.text("Position: understood — keep the CLI tiny memory:m1");
      case "proposal":
      case "proposal-evidence":
        return fake.text("Plain functions in one module. file:src/orders.ts");
      case "critique":
      case "critique-evidence":
        return fake.text("Position: json-file — proven simple file:src/orders.ts");
      case "cluster":
        return fake.text(JSON.stringify(CLUSTER));
      case "ruling":
        return fake.text(JSON.stringify(RULING));
      case "backlog":
      case "backlog:repair":
        return fake.text(JSON.stringify(BACKLOG));
      case "standup":
        return fake.text(
          JSON.stringify({ done: ["T-001 orders fn"], doing: ["list orders"], blockers: [], no_update: false }),
        );
      case "review":
        return fake.text(JSON.stringify({ verdict: "accept", notes: [] }));
      case "retro":
        return fake.text(
          JSON.stringify({
            wentWell: ["green queue"],
            wentBadly: ["slow cold start"],
            agreements: ["run tests before requesting merge"],
          }),
        );
      default:
        break;
    }
    if (purpose.startsWith("doc-prd") || purpose === "docs_PRD") return fake.text(PRD_DOC);
    if (purpose.startsWith("doc-ta") || purpose === "docs_TA") return fake.text(TA_DOC);
    if (purpose.startsWith("doc-design") || purpose === "docs_DESIGN") return fake.text(DESIGN_DOC);
    if (purpose.includes("doc-consistency")) {
      const p = JSON.stringify(req.messages);
      return fake.text(p.includes("TECHNICAL") ? TA_DOC : p.includes("DESIGN") ? DESIGN_DOC : PRD_DOC);
    }
    if (purpose.includes("doc-mermaid-fix")) return fake.text("flowchart LR\n  A-->B");
    return fake.text("ok");
  }
  async *stream(req: ProviderStreamRequest): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    for (const ev of this.answer(req)) yield ev;
  }
}

const provider = new M6Provider();
const base = loadLLMConfig({ home: "/nonexistent" });
const home = mkdtempSync(join(tmpdir(), "af-m6-"));
const profiles = Object.fromEntries(
  (["dev", "architect", "judge", "advisor", "cheap", "utility", "embed"] as const).map((pr) => [
    pr,
    { primary: { provider: "fake", model: "fake-model" }, fallbacks: [] },
  ]),
);
const d = await startDaemon({
  home,
  register: false,
  autoApprove: true, // auto-approves the TEAM gate; sprint_plan cards are resolved by this test via the API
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

async function until<T>(fn: () => Promise<T | undefined | null | false>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    let v: T | undefined | null | false;
    try {
      v = await fn();
    } catch (e) {
      console.error(`[m6] ${what}: poll error ${String(e)}`);
      v = undefined;
    }
    if (v) return v as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(150);
  }
}

// The Windows CI runner stalls multi-worker spawn + worktree + `bun test` chains far beyond budget (observed:
// a worker task pinned in "working" for 10+ minutes where a local Windows run finishes in ~45 s). The Linux CI
// job runs this test always; on Windows it runs whenever not in CI (local `bun test`), which is the path the
// two-account dev workflow exercises. Recorded provider only — no external services.
const skipWinCI = process.platform === "win32" && (!!process.env.AGILEFORGE_CI || !!process.env.CI);

test.skipIf(skipWinCI)(
  "M6 recorded: two sprints, dev+QA lanes, ceremonies written, integrated always green",
  async () => {
    const p = await api.post<ProjectSummary>("/projects", {
      name: "orders-cli",
      problemStatement: "A tiny orders CLI library: create, list and cancel orders as pure functions with tests.",
      source: { type: "greenfield" },
    });
    await api.post(`/projects/${p.id}/start`, {});

    const state = () => api.get<ProjectState>(`/projects/${p.id}/state`);
    const resolved = new Set<string>();
    const approveKind = async (kind: string, ms: number) => {
      const ap = await until(
        () =>
          api
            .get<{ id: string; kind: string; status: string }[]>(`/projects/${p.id}/approvals`)
            .then((l) => l.find((a) => a.kind === kind && !resolved.has(a.id) && a.status === "pending")),
        ms,
        `${kind} approval`,
      );
      resolved.add(ap.id);
      await api.post(`/projects/${p.id}/approvals/${ap.id}`, { decision: "approved", response: { option: "approve" } });
      return ap;
    };
    const watch = setInterval(async () => {
      try {
        const s = await state();
        const tasks = s.tasks.map((t) => `${t.id}:${t.stage}`).join(" ");
        const pend = await api.get<{ kind: string; title: string }[]>(`/projects/${p.id}/approvals?status=pending`);
        console.log(
          `[m6] phase=${s.project.phase} tasks(${tasks}) pending=[${pend.map((a) => `${a.kind}:${a.title.slice(0, 36)}`).join("; ")}]`,
        );
      } catch {
        /* best-effort */
      }
    }, 10_000);

    try {
      // Docs review loop (M5) → sprint planning.
      await until(() => state().then((s) => (s.project.phase === "sme_review" ? s : undefined)), 300_000, "sme_review");
      for (const kind of ["PRD", "TA", "DESIGN"])
        await api.post(`/projects/${p.id}/documents/${kind}/review`, { action: "approve" });

      // Sprint 1 (capacity 4): T-001 + QA acceptance task.
      await approveKind("sprint_plan", 120_000);
      // Sprint 2 (T-002/T-003) plan card appears after sprint 1's retro.
      await approveKind("sprint_plan", 600_000);
      await until(() => state().then((s) => (s.project.phase === "verifying" ? s : undefined)), 900_000, "verifying");
    } finally {
      clearInterval(watch);
    }
    const final = await state();

    // Two completed sprints with the ceremony docs written.
    expect(final.checkpoints.filter((c) => c.kind === "sprint_retro_complete").length).toBeGreaterThanOrEqual(2);
    const sp = join(final.project.repoPath, ".team-memory", "sprints");
    const sprints = readdirSync(sp).filter((x) => x.startsWith("sprint-"));
    expect(sprints.length).toBeGreaterThanOrEqual(2);
    for (const s of sprints.slice(0, 2)) {
      const files = readdirSync(join(sp, s));
      expect(files).toContain("plan.md");
      expect(files).toContain("review.md");
      expect(files).toContain("retro.md");
    }
    // The standup trigger is k-merges/t-minutes (TA §16.7): sprint 1 fires it; assert ≥1 across the project.
    const standups = sprints.reduce(
      (acc, s) =>
        acc +
        (existsSync(join(sp, s, "standups"))
          ? readdirSync(join(sp, s, "standups")).filter((f) => f.startsWith("standup-")).length
          : 0),
      0,
    );
    expect(standups).toBeGreaterThanOrEqual(1);
    // integrated stayed green: every candidate run ended with zero failures; ≥4 merges (T-001..3 + qa).
    const events = await api.events(p.id, 0, 100_000);
    const completed = events.filter((e) => e.type === "qa.run_completed") as Extract<
      (typeof events)[number],
      { type: "qa.run_completed" }
    >[];
    expect(completed.length).toBeGreaterThanOrEqual(4);
    for (const c of completed) expect(c.payload.failed).toBe(0);
    expect(events.filter((e) => e.type === "git.merged").length).toBeGreaterThanOrEqual(4);
    expect(final.checkpoints.filter((c) => c.kind === "task_merged").length).toBeGreaterThanOrEqual(4);
    // every planned task finished
    expect(final.tasks.filter((t) => t.sprintId).every((t) => t.stage === "done" || t.stage === "canceled")).toBe(true);
    expect(final.project.integratedSha).toBeTruthy();
  },
  1_800_000,
);
