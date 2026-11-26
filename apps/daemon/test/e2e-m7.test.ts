// M7 exit demo, recorded (plan P10-15; TA §28 M7): "2 developers work in parallel on FE/BE with an agreed
// contract; no files are clobbered". Real daemon + real worker processes + real git/integrator/QA gate, driven
// by a turn-scripted fake provider (as in e2e-m6). The SME staffs 2 developers (wizard maxDevelopers); the
// backend dev proposes the `orders-api` contract from inside T-001 (contract_propose); the sprint's contract sync
// brings the frontend dev in to review it (contract_check → contract_accept); the parallel gate then starts T-002
// while T-001 is still running. The backend is a real FastAPI app tested with pytest; the frontend is a React
// page plus a typed client tested with bun; QA's acceptance tests hit the real API through FastAPI's TestClient.
// Conflict resolution in integration mode is covered end to end by packages/orchestrator/test/integration-mode.
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient, type ProjectState, type ProjectSummary } from "@agileforge/events";
import type { Provider, ProviderStreamRequest, StreamEvent } from "@agileforge/llm";
import { createKeyStore, createLLM, fake, loadLLMConfig, ModelCatalog, ProviderRegistry } from "@agileforge/llm";
import { startDaemon } from "../src/index.ts";

const HEAD = (names: string[]) => names.map((h) => `## ${h}\ncontent`).join("\n");
const PRD_DOC = `# PRD\n${HEAD(["Problem", "Users", "Goals", "Requirements", "Non-goals", "Success metrics"])}\n### REQ-001: Orders API\nList and create orders over HTTP.\nAcceptance criteria:\n- POST /orders returns 201 and GET /orders lists it\n### REQ-002: Orders page\nThe page lists orders and creates one.\nAcceptance criteria:\n- the client creates an order through POST /orders`;
const TA_DOC = `# TA\n${HEAD(["Architecture", "Components", "Database schema", "APIs", "Data flows", "Infrastructure", "Risks", "Requirement mapping"])}\nREQ-001 | api\nREQ-002 | web\n\`\`\`sql\nCREATE TABLE orders (id INTEGER, item TEXT, qty INTEGER);\n\`\`\`\n\`\`\`yaml\nopenapi: 3.0.0\npaths:\n  /orders:\n    get: {}\n    post: {}\n\`\`\`\n\`\`\`mermaid\nflowchart LR\n  Web-->API\n\`\`\``;
const DESIGN_DOC = `# DESIGN\n${HEAD(["ER diagram", "Flows", "Sequences", "Screens", "Requirement mapping"])}\n\`\`\`mermaid\nerDiagram\n  ORDERS ||--o{ ORDERS : self\n\`\`\`\n\`\`\`mermaid\nflowchart TD\n  List-->Create\n\`\`\`\n\`\`\`mermaid\nsequenceDiagram\n  participant W as Web\n  participant A as API\n  W->>A: POST /orders\n\`\`\`\nREQ-001 | Orders\nREQ-002 | Orders`;
const BACKLOG = {
  epics: [
    {
      id: "E-1",
      title: "Orders CRUD",
      stories: [
        {
          id: "S-1",
          title: "orders end to end",
          req_ids: ["REQ-001", "REQ-002"],
          tasks: [
            {
              id: "T-001",
              title: "orders api (FastAPI)",
              req_ids: ["REQ-001"],
              lane: "backend",
              depends_on: [],
              contracts: ["orders-api"],
              allowed_paths: ["api/**"],
              acceptance: ["POST /orders returns 201", "GET /orders lists created orders"],
              estimate: "M",
              test_command: "python -m pytest -q -p no:asyncio api",
            },
            {
              id: "T-002",
              title: "orders page (React)",
              req_ids: ["REQ-002"],
              lane: "frontend",
              depends_on: [],
              contracts: ["orders-api"],
              allowed_paths: ["web/**"],
              acceptance: ["the page lists orders", "createOrder posts to /orders"],
              estimate: "M",
              test_command: "bun test web",
            },
          ],
        },
      ],
    },
  ],
};
const CLUSTER = {
  questions: [{ id: "q1", question: "API style?", options: ["REST", "GraphQL"], proposed_by: [] }],
  agreed: [],
};
const RULING = {
  decisions: [{ question_id: "q1", decision: "REST", rationale: "CRUD", confidence: 0.9, dissent: [] }],
  summary: "REST + React",
};

const OPENAPI = `openapi: 3.0.0
info: { title: orders, version: "1" }
paths:
  /orders:
    get:
      responses: { "200": { description: list of {id, item, qty} } }
    post:
      requestBody: { content: { application/json: { schema: { item: string, qty: integer } } } }
      responses: { "201": { description: the created order } }
`;
const API_MAIN = `from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI()
ORDERS: list[dict] = []


class OrderIn(BaseModel):
    item: str
    qty: int = 1


@app.get("/orders")
def list_orders() -> list[dict]:
    return ORDERS


@app.post("/orders", status_code=201)
def create_order(o: OrderIn) -> dict:
    order = {"id": len(ORDERS) + 1, "item": o.item, "qty": o.qty}
    ORDERS.append(order)
    return order
`;
const API_TEST = `from fastapi.testclient import TestClient

from api.main import app

client = TestClient(app)


def test_create_then_list():
    r = client.post("/orders", json={"item": "tea", "qty": 2})
    assert r.status_code == 201
    assert r.json()["item"] == "tea"
    assert any(o["item"] == "tea" for o in client.get("/orders").json())
`;
const WEB_API = `export interface Order {
  id: number;
  item: string;
  qty: number;
}

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<Response>;

export async function listOrders(base: string, f: Fetch = fetch): Promise<Order[]> {
  const r = await f(\`\${base}/orders\`);
  return (await r.json()) as Order[];
}

export async function createOrder(base: string, item: string, qty = 1, f: Fetch = fetch): Promise<Order> {
  const r = await f(\`\${base}/orders\`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item, qty }),
  });
  if (r.status !== 201) throw new Error(\`create failed: \${r.status}\`);
  return (await r.json()) as Order;
}
`;
const WEB_PAGE = `import { useEffect, useState } from "react";
import { createOrder, listOrders, type Order } from "./api.ts";

export function OrdersPage({ base }: { base: string }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [item, setItem] = useState("");
  useEffect(() => {
    void listOrders(base).then(setOrders);
  }, [base]);
  return (
    <main>
      <h1>Orders</h1>
      <ul>{orders.map((o) => <li key={o.id}>{o.item} × {o.qty}</li>)}</ul>
      <input value={item} onChange={(e) => setItem(e.target.value)} />
      <button type="button" onClick={async () => setOrders([...orders, await createOrder(base, item)])}>Add</button>
    </main>
  );
}
`;
const WEB_TEST = `import { expect, test } from "bun:test";
import { createOrder, listOrders } from "./api.ts";

test("createOrder posts the contract's body and returns the 201 order", async () => {
  const calls: { url: string; init?: { method?: string; body?: string } }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ url, ...(init ? { init } : {}) });
    return new Response(JSON.stringify({ id: 1, item: "tea", qty: 2 }), { status: 201 });
  };
  const o = await createOrder("http://x", "tea", 2, f);
  expect(o).toEqual({ id: 1, item: "tea", qty: 2 });
  expect(calls[0]).toEqual({ url: "http://x/orders", init: expect.objectContaining({ method: "POST", body: '{"item":"tea","qty":2}' }) });
});

test("listOrders reads GET /orders", async () => {
  const f = async () => new Response("[]", { status: 200 });
  expect(await listOrders("http://x", f)).toEqual([]);
});
`;
const QA = {
  "REQ-001": `import { expect, test } from "bun:test";

test("REQ-001 POST /orders returns 201 and GET /orders lists it (real FastAPI app)", () => {
  const py = [
    "from fastapi.testclient import TestClient",
    "from api.main import app",
    "c = TestClient(app)",
    "r = c.post('/orders', json={'item': 'qa', 'qty': 1})",
    "assert r.status_code == 201, r.status_code",
    "assert any(o['item'] == 'qa' for o in c.get('/orders').json())",
  ].join("\\n");
  const p = Bun.spawnSync(["python", "-c", py], { stderr: "pipe" });
  expect(p.stderr.toString()).toBe("");
  expect(p.exitCode).toBe(0);
});
`,
  "REQ-002": `import { expect, test } from "bun:test";
import { createOrder } from "../../web/api.ts";

test("REQ-002 the client creates an order through POST /orders", async () => {
  let seen = "";
  const f = async (url: string, init?: { method?: string }) => {
    seen = \`\${init?.method ?? "GET"} \${url}\`;
    return new Response(JSON.stringify({ id: 7, item: "qa", qty: 1 }), { status: 201 });
  };
  expect((await createOrder("http://api", "qa", 1, f)).id).toBe(7);
  expect(seen).toBe("POST http://api/orders");
});
`,
};

// Set once the project exists: the scripted backend dev waits on real state (contract agreed, T-002 running).
let api: DaemonClient;
let projectId = "";

async function stateNow(): Promise<ProjectState | null> {
  return projectId ? api.get<ProjectState>(`/projects/${projectId}/state`).catch(() => null) : null;
}
async function waitFor(pred: (s: ProjectState) => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const s = await stateNow();
    if (s && pred(s)) return true;
    await Bun.sleep(200);
  }
  return false;
}

class M7Provider implements Provider {
  readonly id = "fake";
  private steps = new Map<string, number>();
  readonly waits: Record<string, boolean> = {};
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
  private async answer(req: ProviderStreamRequest): Promise<StreamEvent[]> {
    const purpose = req.attribution.purpose;
    const agent = String(req.attribution.agentId ?? "");
    const taskId = String(req.attribution.taskId ?? "");
    const prompt = JSON.stringify(req.messages);
    if (purpose === "agent_turn" && taskId) {
      if (agent === "qa-01") {
        const reqId = /REQ-(\d{3})/.exec(prompt)?.[0] ?? "REQ-001";
        const n = this.next(`qa:${taskId}`);
        return n === 0
          ? fake.toolCall(
              "write",
              { path: `qa/acceptance/${reqId}.test.ts`, content: QA[reqId as keyof typeof QA] },
              `qw${n}`,
            )
          : n === 1
            ? fake.toolCall("run_tests", { command: "bun test qa" }, `qr${n}`)
            : n === 2
              ? fake.toolCall("git_commit", { type: "test", summary: `acceptance ${reqId}`, reqs: [reqId] }, `qc${n}`)
              : fake.text("acceptance green");
      }
      if (agent.startsWith("dev-be")) {
        const n = this.next(`be:${taskId}`);
        if (n === 0)
          return fake.toolCall(
            "contract_propose",
            { name: "orders-api", kind: "api_contract", spec: OPENAPI, consumers: ["dev-fe-01"] },
            "bp0",
          );
        if (n === 1) {
          // Keep working only once the consumer agreed (the producer does not build on an unagreed contract).
          this.waits.agreed = await waitFor(
            (s) => (s.contracts ?? []).some((c) => c.name === "orders-api" && c.status !== "proposed"),
            240_000,
          );
          return fake.toolCall("write", { path: "api/main.py", content: API_MAIN }, "bw1");
        }
        if (n === 2) return fake.toolCall("write", { path: "api/test_orders.py", content: API_TEST }, "bw2");
        if (n === 3) return fake.toolCall("run_tests", { command: "python -m pytest -q -p no:asyncio api" }, "br3");
        if (n === 4) {
          // Prove the overlap: commit only once the frontend task has started (it may already have merged).
          this.waits.overlap = await waitFor(
            (s) =>
              s.tasks.some((t) => t.id === "T-002" && ["working", "merging", "qa_testing", "done"].includes(t.stage)),
            240_000,
          );
          return fake.toolCall("git_commit", { type: "feat", summary: "orders api", reqs: ["REQ-001"] }, "bc4");
        }
        return fake.text("orders api done: FastAPI + pytest green");
      }
      if (agent.startsWith("dev-fe")) {
        if (prompt.includes("CONTRACT SYNC for")) {
          const n = this.next(`fe-review:${taskId}`);
          return n === 0
            ? fake.toolCall("contract_check", { name: "orders-api" }, "fr0")
            : n === 1
              ? fake.toolCall("contract_accept", { name: "orders-api" }, "fr1")
              : fake.text("orders-api accepted: GET/POST /orders cover the page");
        }
        const n = this.next(`fe:${taskId}`);
        return n === 0
          ? fake.toolCall("write", { path: "web/api.ts", content: WEB_API }, "fw0")
          : n === 1
            ? fake.toolCall("write", { path: "web/OrdersPage.tsx", content: WEB_PAGE }, "fw1")
            : n === 2
              ? fake.toolCall("write", { path: "web/orders.test.ts", content: WEB_TEST }, "fw2")
              : n === 3
                ? fake.toolCall("run_tests", { command: "bun test web" }, "fr3")
                : n === 4
                  ? fake.toolCall("git_commit", { type: "feat", summary: "orders page", reqs: ["REQ-002"] }, "fc4")
                  : fake.text("orders page done");
      }
      return fake.text("nothing to do");
    }
    switch (purpose) {
      case "complexity_score":
        return fake.text(JSON.stringify({ layers: ["ui", "api"], integrations: [] }));
      case "ack":
        return fake.text("Position: understood — REST API + React page memory:m1");
      case "proposal":
      case "proposal-evidence":
        return fake.text("FastAPI backend, React frontend, one REST contract. file:api/main.py");
      case "critique":
      case "critique-evidence":
        return fake.text("Position: REST — CRUD only file:api/main.py");
      case "cluster":
        return fake.text(JSON.stringify(CLUSTER));
      case "ruling":
        return fake.text(JSON.stringify(RULING));
      case "backlog":
      case "backlog:repair":
        return fake.text(JSON.stringify(BACKLOG));
      case "standup":
        return fake.text(
          JSON.stringify({ done: ["T-001 api"], doing: ["T-002 page"], blockers: [], no_update: false }),
        );
      case "review":
        return fake.text(JSON.stringify({ verdict: "accept", notes: [] }));
      case "retro":
        return fake.text(
          JSON.stringify({
            wentWell: ["contract first"],
            wentBadly: [],
            agreements: ["propose contracts at task start"],
          }),
        );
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

const provider = new M7Provider();
const base = loadLLMConfig({ home: "/nonexistent" });
const home = mkdtempSync(join(tmpdir(), "af-m7-"));
const profiles = Object.fromEntries(
  (["dev", "architect", "judge", "advisor", "cheap", "utility", "embed"] as const).map((pr) => [
    pr,
    { primary: { provider: "fake", model: "fake-model" }, fallbacks: [] },
  ]),
);
const d = await startDaemon({
  home,
  register: false,
  autoApprove: true,
  llm: () =>
    createLLM({
      registry: new ProviderRegistry().register(provider),
      keys: createKeyStore({ env: {}, path: "/nonexistent" }),
      catalog: new ModelCatalog(),
      config: { ...base, profiles },
    }),
});
afterAll(() => d.stop());
api = new DaemonClient({ url: d.info.url, token: d.info.token });

async function until<T>(fn: () => Promise<T | undefined | null | false>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(150);
  }
}

const git = (cwd: string, args: string[]) =>
  Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe" })
    .stdout.toString()
    .trim();

// Same Windows-CI rule as M6 (multi-worker spawn chains stall far beyond budget there); Linux CI always runs it.
// Python must really run pytest here (a stale user-site pytest-asyncio crashes pytest 9 at collection, hence
// `-p no:asyncio` in every pytest command of this run).
const hasPython =
  Bun.spawnSync(["python", "-c", "import fastapi, httpx, pytest"]).exitCode === 0 &&
  Bun.spawnSync(["python", "-m", "pytest", "--version", "-p", "no:asyncio"]).exitCode === 0;
const skip = (process.platform === "win32" && (!!process.env.AGILEFORGE_CI || !!process.env.CI)) || !hasPython;

test.skipIf(skip)(
  "M7 recorded: FE/BE developers in parallel on an agreed contract; no clobbered files; integrated green",
  async () => {
    const p = await api.post<ProjectSummary>("/projects", {
      name: "orders-crud",
      problemStatement:
        "Orders CRUD: a FastAPI backend (list/create orders) and a React page that lists and creates them.",
      source: { type: "greenfield" },
      maxDevelopers: 2,
    });
    projectId = p.id;
    await api.post(`/projects/${p.id}/start`, {});
    const state = () => api.get<ProjectState>(`/projects/${p.id}/state`);
    // M7_TRACE=<file> writes progress there (bun buffers test output until the test ends).
    const trace = (line: string) =>
      process.env.M7_TRACE ? appendFileSync(process.env.M7_TRACE, `${line}\n`) : console.log(line);
    const watch = setInterval(async () => {
      const s = await state().catch(() => null);
      if (s)
        trace(
          `[m7] phase=${s.project.phase} tasks(${s.tasks.map((t) => `${t.id}:${t.stage}`).join(" ")}) contracts(${(s.contracts ?? []).map((c) => `${c.name}:${c.status}`).join(" ")})`,
        );
    }, 5_000);
    try {
      await until(() => state().then((s) => s.project.phase === "sme_review" && s), 300_000, "sme_review");
      for (const kind of ["PRD", "TA", "DESIGN"])
        await api.post(`/projects/${p.id}/documents/${kind}/review`, { action: "approve" });
      const plan = await until(
        () =>
          api
            .get<{ id: string; kind: string; status: string }[]>(`/projects/${p.id}/approvals`)
            .then((l) => l.find((a) => a.kind === "sprint_plan" && a.status === "pending")),
        180_000,
        "sprint_plan approval",
      );
      await api.post(`/projects/${p.id}/approvals/${plan.id}`, {
        decision: "approved",
        response: { option: "approve" },
      });
      await until(
        () =>
          state().then(
            (s) => s.tasks.length > 0 && s.tasks.every((t) => t.stage === "done" || t.stage === "canceled") && s,
          ),
        900_000,
        "every task done",
      );
    } finally {
      clearInterval(watch);
    }
    const final = await state();
    const repo = final.project.repoPath;

    // Team: the SME's two developers, FE + BE lanes, parallelism 2.
    const team = await api.get<{
      roster: { developers: number; maxParallel: number; seats: { id: string; lane: string | null }[] };
    }>(`/projects/${p.id}/team`);
    expect([team.roster.developers, team.roster.maxParallel]).toEqual([2, 2]);
    expect(team.roster.seats.filter((s) => s.id.startsWith("dev-")).map((s) => s.lane)).toEqual([
      "frontend",
      "backend",
    ]);

    // Contract: proposed by the backend dev, agreed by the frontend dev in the contract sync review.
    const c = (final.contracts ?? []).find((x) => x.name === "orders-api");
    expect(c?.ownerAgentId).toBe("dev-be-01");
    expect(c?.consumerAgentIds).toEqual(["dev-fe-01"]);
    expect(["agreed", "fulfilled", "verified"]).toContain(c!.status);
    expect(provider.waits.agreed).toBe(true);

    // Parallel: T-002 started working while T-001 was still in `working` (before it requested its merge).
    const events = await api.events(p.id, 0, 100_000);
    const stage = (task: string, to: string) =>
      events.find(
        (e) => e.type === "task.stage_changed" && e.taskId === task && (e.payload as { to: string }).to === to,
      )?.ts;
    expect(provider.waits.overlap).toBe(true);
    expect(stage("T-002", "working")!).toBeLessThan(stage("T-001", "merging")!);
    expect(
      events.some((e) => e.type === "meeting.started" && (e.payload as { kind: string }).kind === "contract_sync"),
    ).toBe(true);
    expect(final.tasks.find((t) => t.id === "T-001")!.assignedAgentId).toBe("dev-be-01");
    expect(final.tasks.find((t) => t.id === "T-002")!.assignedAgentId).toBe("dev-fe-01");

    // No clobbered files: each task's commits touch only its own leased paths.
    const filesOf = (task: string) =>
      git(repo, ["log", "integrated", `--grep=^Task: ${task}$`, "--name-only", "--format="])
        .split("\n")
        .filter(Boolean);
    expect(filesOf("T-001").length).toBeGreaterThan(0);
    expect(filesOf("T-001").every((f) => f.startsWith("api/"))).toBe(true);
    expect(filesOf("T-002").every((f) => f.startsWith("web/"))).toBe(true);
    expect(filesOf("T-002")).toContain("web/OrdersPage.tsx");
    for (const qa of ["T-901", "T-902"]) expect(filesOf(qa).every((f) => f.startsWith("qa/acceptance/"))).toBe(true);

    // integrated stayed green: every candidate run passed; all four tasks merged.
    const runs = events.filter((e) => e.type === "qa.run_completed") as Extract<
      (typeof events)[number],
      { type: "qa.run_completed" }
    >[];
    expect(runs.length).toBeGreaterThanOrEqual(4);
    for (const r of runs) expect(r.payload.failed).toBe(0);
    expect(events.filter((e) => e.type === "git.merged").length).toBeGreaterThanOrEqual(4);
    // The final integrated SHA, checked out fresh (the main checkout holds the daemon's untracked team memory).
    const fin = join(mkdtempSync(join(tmpdir(), "af-m7-final-")), "wt");
    git(repo, ["worktree", "add", "-q", "--detach", fin, "integrated"]);
    expect(Bun.spawnSync(["python", "-m", "pytest", "-q", "-p", "no:asyncio", "api"], { cwd: fin }).exitCode).toBe(0);
    expect(Bun.spawnSync([process.execPath, "test", "web", "qa"], { cwd: fin }).exitCode).toBe(0);
  },
  1_800_000,
);
