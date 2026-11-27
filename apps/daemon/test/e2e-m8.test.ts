// M8 exit demo, recorded (plan P11-13; TA §28 M8): "the verifier produces a report against the PRD using only
// evidence that ran; the advisor is consulted on a stuck bug; the supervisor catches an injected loop". Real daemon +
// real worker processes + real git/QA gate, turn-scripted fake provider (as in e2e-m6/m7):
// - the developer writes a bug, then re-runs the same failing test (the injected loop); the worker's LoopGuard
//   raises supervisor.alert and the daemon supervisor steers it into debugging mode;
// - the developer asks the advisor (ask_advisor → advisor_calls), applies the advice, goes green, commits;
// - after the sprint the verifier runs the suite on integrated, judges REQ-002's acceptance test weak, writes a probe
//   that runs, and marks every REQ MET; merge_to_main is approved; main is fast-forwarded; the project completes.
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient, type ProjectState, type ProjectSummary } from "@agileforge/events";
import type { Provider, ProviderStreamRequest, StreamEvent } from "@agileforge/llm";
import { createKeyStore, createLLM, fake, loadLLMConfig, ModelCatalog, ProviderRegistry } from "@agileforge/llm";
import { startDaemon } from "../src/index.ts";

const HEAD = (names: string[]) => names.map((h) => `## ${h}\ncontent`).join("\n");
const PRD_DOC = `# PRD
${HEAD(["Problem", "Users", "Goals"])}
## Requirements
### REQ-001: Create order
Acceptance criteria:
- createOrder returns 201
### REQ-002: Count orders
Acceptance criteria:
- countOrders returns 0 for an empty store
${HEAD(["Non-goals", "Success metrics"])}`;
const TA_DOC = `# TA\n${HEAD(["Architecture", "Components", "Database schema", "APIs", "Data flows", "Infrastructure", "Risks", "Requirement mapping"])}\nREQ-001 | api\nREQ-002 | api\n\`\`\`sql\nCREATE TABLE orders (id TEXT);\n\`\`\`\n\`\`\`yaml\nopenapi: 3.0.0\npaths:\n  /orders:\n    post: {}\n\`\`\`\n\`\`\`mermaid\nflowchart LR\n  UI-->API\n\`\`\``;
const DESIGN_DOC = `# DESIGN\n${HEAD(["ER diagram", "Flows", "Sequences", "Screens", "Requirement mapping"])}\n\`\`\`mermaid\nerDiagram\n  ORDERS ||--o{ ITEMS : has\n\`\`\`\n\`\`\`mermaid\nflowchart TD\n  A-->B\n\`\`\`\n\`\`\`mermaid\nsequenceDiagram\n  participant U\n  U->>U: x\n\`\`\`\nREQ-001 | A\nREQ-002 | A`;
const BACKLOG = {
  epics: [
    {
      id: "E-1",
      title: "Orders",
      stories: [
        {
          id: "S-1",
          title: "orders core",
          req_ids: ["REQ-001", "REQ-002"],
          tasks: [
            {
              id: "T-001",
              title: "orders functions",
              req_ids: ["REQ-001", "REQ-002"],
              lane: "backend",
              depends_on: [],
              contracts: [],
              allowed_paths: ["src/**", "test/**"],
              acceptance: ["createOrder returns 201", "countOrders returns 0 when empty"],
              estimate: "M",
            },
          ],
        },
      ],
    },
  ],
};
const CLUSTER = {
  questions: [{ id: "q1", question: "Store?", options: ["memory", "file"], proposed_by: [] }],
  agreed: [],
};
const RULING = {
  decisions: [{ question_id: "q1", decision: "memory", rationale: "tiny", confidence: 0.9, dissent: [] }],
  summary: "ok",
};

const BUGGY =
  "export const createOrder = () => 201;\nconst store: string[] = [];\nexport const countOrders = (): number => store.length + 1;\n";
const FIXED =
  "export const createOrder = () => 201;\nconst store: string[] = [];\nexport const countOrders = (): number => store.length;\n";
const UNIT =
  'import { expect, test } from "bun:test";\nimport { countOrders, createOrder } from "../src/orders.ts";\ntest("create", () => expect(createOrder()).toBe(201));\ntest("count empty", () => expect(countOrders()).toBe(0));\n';
const QA: Record<string, string> = {
  "REQ-001":
    'import { expect, test } from "bun:test";\nimport { createOrder } from "../../src/orders.ts";\ntest("REQ-001 createOrder returns 201", () => expect(createOrder()).toBe(201));\n',
  // Deliberately weak: only checks the type, not "0 for an empty store" — the verifier's judge must notice.
  "REQ-002":
    'import { expect, test } from "bun:test";\nimport { countOrders } from "../../src/orders.ts";\ntest("REQ-002 countOrders is a number", () => expect(typeof countOrders()).toBe("number"));\n',
};
const PROBE =
  'import { expect, test } from "bun:test";\nimport { countOrders } from "../../src/orders.ts";\ntest("REQ-002 probe: countOrders returns 0 for an empty store", () => expect(countOrders()).toBe(0));\n';
const ADVICE = {
  diagnosis: "countOrders adds 1 to store.length, so an empty store reports 1 (src/orders.ts:3).",
  rootCauseHypotheses: [
    { hypothesis: "off-by-one in countOrders", evidence: ["[1]", "src/orders.ts"], confidence: "high" },
  ],
  recommendedSteps: ["Return store.length without the + 1", "Re-run the count test"],
  risks: [],
  validation: ["'count empty' passes"],
};

class M8Provider implements Provider {
  readonly id = "fake";
  private steps = new Map<string, number>();
  readonly seen = { supervisorSteer: false, advisorAsked: false, judgeCalls: 0 };
  supports(m: { provider: string }) {
    return m.provider === "fake";
  }
  async available() {
    return true;
  }
  async listModels() {
    return ["fake-model"];
  }
  private next(k: string) {
    const n = this.steps.get(k) ?? 0;
    this.steps.set(k, n + 1);
    return n;
  }
  private async answer(req: ProviderStreamRequest): Promise<StreamEvent[]> {
    const purpose = req.attribution.purpose;
    const agent = String(req.attribution.agentId ?? "");
    const taskId = String(req.attribution.taskId ?? "");
    const prompt = JSON.stringify(req.messages);
    if (purpose === "advisor_debugging") {
      this.seen.advisorAsked = true;
      return fake.text(JSON.stringify(ADVICE));
    }
    if (purpose === "verifier_probe")
      return fake.text(JSON.stringify({ path: "qa/verifier/REQ-002.probe.test.ts", content: PROBE }));
    if (purpose === "verifier_judge") {
      this.seen.judgeCalls++;
      const weak = prompt.includes("REQ-002") && !prompt.includes("probe");
      return fake.text(
        JSON.stringify(
          weak
            ? { covers: false, reason: "only checks the type, not 0 for an empty store" }
            : { covers: true, reason: "asserts every criterion" },
        ),
      );
    }
    if (purpose === "agent_turn" && taskId) {
      if (agent === "qa-01") {
        const reqId = /REQ-(\d{3})/.exec(prompt)?.[0] ?? "REQ-001";
        const n = this.next(`qa:${taskId}`);
        return n === 0
          ? fake.toolCall("write", { path: `qa/acceptance/${reqId}.test.ts`, content: QA[reqId] }, `qw${n}`)
          : n === 1
            ? fake.toolCall("run_tests", { command: "bun test qa" }, `qr${n}`)
            : n === 2
              ? fake.toolCall("git_commit", { type: "test", summary: `acceptance ${reqId}`, reqs: [reqId] }, `qc${n}`)
              : fake.text("acceptance green");
      }
      const n = this.next(`dev:${taskId}`);
      if (n === 0) return fake.toolCall("write", { path: "src/orders.ts", content: BUGGY }, "d0");
      if (n === 1) return fake.toolCall("write", { path: "test/orders.test.ts", content: UNIT }, "d1");
      // The injected loop: the same failing call three times.
      if (n >= 2 && n <= 4) return fake.toolCall("run_tests", { command: "bun test test" }, `d${n}`);
      if (n === 5) {
        // Give the supervisor tick time to steer (steering lands at the next turn boundary).
        await Bun.sleep(1500);
        return fake.toolCall("read", { path: "src/orders.ts" }, "d5");
      }
      if (n === 6) {
        this.seen.supervisorSteer = prompt.includes("[supervisor]");
        return fake.toolCall(
          "ask_advisor",
          {
            topic: "debugging",
            question: "count empty keeps failing — why does countOrders return 1?",
            errors: ["(fail) count empty\nexpect(received).toBe(0) received 1"],
            files: ["src/orders.ts"],
          },
          "d6",
        );
      }
      if (n === 7) return fake.toolCall("write", { path: "src/orders.ts", content: FIXED }, "d7");
      if (n === 8) return fake.toolCall("run_tests", { command: "bun test test" }, "d8");
      if (n === 9)
        return fake.toolCall(
          "git_commit",
          { type: "fix", summary: "orders functions", reqs: ["REQ-001", "REQ-002"] },
          "d9",
        );
      return fake.text("done: tests green after the advisor's fix");
    }
    switch (purpose) {
      case "complexity_score":
        return fake.text(JSON.stringify({ layers: ["api"], integrations: [] }));
      case "ack":
        return fake.text("Position: understood memory:m1");
      case "proposal":
      case "proposal-evidence":
        return fake.text("Pure functions. file:src/orders.ts");
      case "critique":
      case "critique-evidence":
        return fake.text("Position: memory file:src/orders.ts");
      case "cluster":
        return fake.text(JSON.stringify(CLUSTER));
      case "ruling":
        return fake.text(JSON.stringify(RULING));
      case "backlog":
      case "backlog:repair":
        return fake.text(JSON.stringify(BACKLOG));
      case "standup":
        return fake.text(JSON.stringify({ done: [], doing: ["T-001"], blockers: [], no_update: false }));
      case "review":
        return fake.text(JSON.stringify({ verdict: "accept", notes: [] }));
      case "retro":
        return fake.text(JSON.stringify({ wentWell: ["advisor"], wentBadly: ["loop"], agreements: ["ask earlier"] }));
      default:
        break;
    }
    if (purpose.startsWith("doc-prd") || purpose === "docs_PRD") return fake.text(PRD_DOC);
    if (purpose.startsWith("doc-ta") || purpose === "docs_TA") return fake.text(TA_DOC);
    if (purpose.startsWith("doc-design") || purpose === "docs_DESIGN") return fake.text(DESIGN_DOC);
    if (purpose.includes("doc-consistency"))
      return fake.text(prompt.includes("TECHNICAL") ? TA_DOC : prompt.includes("DESIGN") ? DESIGN_DOC : PRD_DOC);
    if (purpose.includes("doc-mermaid-fix")) return fake.text("flowchart LR\n  A-->B");
    return fake.text("ok");
  }
  async *stream(req: ProviderStreamRequest): AsyncIterable<StreamEvent> {
    for (const ev of await this.answer(req)) yield ev;
  }
}

const provider = new M8Provider();
const base = loadLLMConfig({ home: "/nonexistent" });
const profiles = Object.fromEntries(
  (["dev", "architect", "judge", "advisor", "cheap", "utility", "embed"] as const).map((pr) => [
    pr,
    { primary: { provider: "fake", model: "fake-model" }, fallbacks: [] },
  ]),
);
const d = await startDaemon({
  home: mkdtempSync(join(tmpdir(), "af-m8-")),
  register: false,
  autoApprove: true,
  superviseEveryMs: 300,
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
    const v = await fn().catch(() => undefined);
    if (v) return v as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(150);
  }
}
const skip = process.platform === "win32" && (!!process.env.AGILEFORGE_CI || !!process.env.CI);

test.skipIf(skip)(
  "M8 recorded: supervisor catches the injected loop, the advisor unsticks the bug, the verifier reports on evidence that ran",
  async () => {
    const p = await api.post<ProjectSummary>("/projects", {
      name: "orders-m8",
      problemStatement: "A tiny orders library: create and count orders, with tests.",
      source: { type: "greenfield" },
      maxDevelopers: 1,
    });
    await api.post(`/projects/${p.id}/start`, {});
    const state = () => api.get<ProjectState>(`/projects/${p.id}/state`);
    const trace = (l: string) => (process.env.M8_TRACE ? appendFileSync(process.env.M8_TRACE, `${l}\n`) : undefined);
    const watch = setInterval(async () => {
      const s = await state().catch(() => null);
      if (s) trace(`[m8] phase=${s.project.phase} tasks(${s.tasks.map((t) => `${t.id}:${t.stage}`).join(" ")})`);
    }, 5_000);
    const approve = async (kind: string, ms: number) => {
      const a = await until(
        () =>
          api
            .get<{ id: string; kind: string; status: string }[]>(`/projects/${p.id}/approvals`)
            .then((l) => l.find((x) => x.kind === kind && x.status === "pending")),
        ms,
        `${kind} approval`,
      );
      await api.post(`/projects/${p.id}/approvals/${a.id}`, { decision: "approved", response: { option: "approve" } });
    };
    try {
      await until(() => state().then((s) => s.project.phase === "sme_review" && s), 300_000, "sme_review");
      for (const kind of ["PRD", "TA", "DESIGN"])
        await api.post(`/projects/${p.id}/documents/${kind}/review`, { action: "approve" });
      await approve("sprint_plan", 180_000);
      await approve("merge_to_main", 900_000);
      await until(() => state().then((s) => s.project.phase === "completed" && s), 120_000, "completed");
    } finally {
      clearInterval(watch);
    }
    const final = await state();
    const events = await api.events(p.id, 0, 100_000);

    // 1. The supervisor caught the injected loop: the worker's LoopGuard alert, then the supervisor's debugging step.
    const alerts = events.filter((e) => e.type === "supervisor.alert") as Extract<
      (typeof events)[number],
      { type: "supervisor.alert" }
    >[];
    const loop = alerts.find((a) => a.payload.detector === "loop" && !a.payload.action);
    expect(loop?.payload.message).toContain("run_tests called 3×");
    expect(alerts.some((a) => a.payload.detector === "loop" && a.payload.action === "debugging")).toBe(true);
    expect(provider.seen.supervisorSteer).toBe(true);

    // 2. The advisor was consulted on the stuck bug and its advice recorded; the bug got fixed.
    expect(provider.seen.advisorAsked).toBe(true);
    const ov = await api.get<{ calls: { agentId: string; topic: string; advice: { diagnosis: string } }[] }>(
      `/projects/${p.id}/oversight`,
    );
    expect(ov.calls[0]).toMatchObject({ agentId: "dev-be-01", topic: "debugging" });
    expect(ov.calls[0]!.advice.diagnosis).toContain("adds 1 to store.length");
    expect(final.tasks.find((t) => t.id === "T-001")!.stage).toBe("done");

    // 3. The verifier: every REQ MET on tests that ran on integrated; REQ-002 needed a probe (weak acceptance test).
    const v = await api.get<{ verification: { allMet: boolean; sha: string }; report: string; rtm: { req: string }[] }>(
      `/projects/${p.id}/verification`,
    );
    expect(v.verification.allMet).toBe(true);
    expect(v.report).toContain("| REQ-001 | ✅ MET |");
    expect(v.report).toContain("| REQ-002 | ✅ MET |");
    expect(v.report).toContain("REQ-002 probe: countOrders returns 0 for an empty store");
    expect(provider.seen.judgeCalls).toBeGreaterThanOrEqual(3);
    const repo = final.project.repoPath;
    expect(existsSync(join(repo, ".team-memory", "rtm.md"))).toBe(true);
    expect(readFileSync(join(repo, ".team-memory", "rtm.md"), "utf8")).toContain("REQ-002");

    // merge_to_main → main fast-forwarded to integrated → completed (with its checkpoint).
    const sha = (ref: string) =>
      Bun.spawnSync(["git", "rev-parse", ref], { cwd: repo, stdout: "pipe" }).stdout.toString().trim();
    const main = Bun.spawnSync(["git", "rev-parse", "--abbrev-ref", "HEAD"], { cwd: repo, stdout: "pipe" })
      .stdout.toString()
      .trim();
    expect(sha(main)).toBe(sha("integrated"));
    expect(final.project.phase).toBe("completed");
    expect(final.checkpoints.some((c) => c.kind === "completed")).toBe(true);
    expect(final.checkpoints.some((c) => c.kind === "pre_verification")).toBe(true);
  },
  1_800_000,
);
