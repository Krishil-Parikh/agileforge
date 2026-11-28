// Documents API (P8-17) against a tmp vault + stub ProjectRuntime.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectRuntime } from "@agileforge/orchestrator";
import { HttpRouter } from "../src/http.ts";
import { type DocumentsDeps, documentsRoutes } from "../src/index.ts";

const HEAD = (names: string[]) => names.map((h) => `## ${h}\ncontent ${h}`).join("\n");
const PRD_OK = `# PRD\n${HEAD(["Problem", "Users", "Goals", "Requirements", "Non-goals", "Success metrics"])}`;
const TA_OK = HEAD([
  "Architecture",
  "Components",
  "Database schema",
  "APIs",
  "Data flows",
  "Infrastructure",
  "Risks",
  "Requirement mapping",
]);
const DESIGN_OK = HEAD(["ER diagram", "Flows", "Sequences", "Screens", "Requirement mapping"]);

async function data<T>(res: Response | undefined): Promise<T> {
  return ((await res!.json()) as { data: T }).data;
}

function setup() {
  const repo = mkdtempSync(join(tmpdir(), "af-docs-"));
  const rt = {
    id: "proj-1",
    project: { repo_path: repo },
    tx: (fn: () => unknown) => fn(),
    emit: () => {},
  } as unknown as ProjectRuntime;
  const approvals: { kind: string; title: string; payload: Record<string, unknown> }[] = [];
  const checkpoints: string[] = [];
  const closed: string[] = [];
  const deps: DocumentsDeps = {
    closeApprovals: (_r, kind) => {
      closed.push(kind);
    },
    getRt: () => rt,
    approval: (_r, kind, title, payload) => {
      approvals.push({ kind, title, payload });
      return `apr-${approvals.length}`;
    },
    checkpoint: (_r, kind) => {
      checkpoints.push(kind);
      return "ck-1";
    },
  };
  const r = new HttpRouter();
  documentsRoutes(r, deps);
  const call = (method: string, path: string, body?: unknown) =>
    r.handle(new Request(`http://x${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
  return { repo, approvals, checkpoints, closed, call };
}

test("unknown kind 404s; missing doc 404s", async () => {
  const { call } = setup();
  expect((await call("GET", "/projects/proj-1/documents/NOPE"))!.status).toBe(404);
  expect((await call("GET", "/projects/proj-1/documents/PRD"))!.status).toBe(404);
});

test("edit → versions, comments → resolve, diff between versions", async () => {
  const { call } = setup();
  let res = await call("POST", "/projects/proj-1/documents/PRD/review", { action: "edit", content: PRD_OK });
  let d = await data<{ version: number; sections?: string[] }>(res);
  expect([d.version, d.sections]).toEqual([1, []]);

  res = await call("POST", "/projects/proj-1/documents/PRD/review", {
    action: "edit",
    content: PRD_OK.replace("content Problem", "content Problem restated"),
  });
  d = await data<{ version: number }>(res);
  expect(d.version).toBe(2);

  res = await call("GET", "/projects/proj-1/documents/PRD?diffA=1&diffB=2");
  const diff = (await data<{ diff: string[] }>(res)).diff.join("\n");
  expect(diff).toContain("-content Problem");
  expect(diff).toContain("+content Problem restated");

  res = await call("POST", "/projects/proj-1/documents/PRD/review", {
    action: "comment",
    section: "Goals",
    text: "measurable",
  });
  expect(res!.status).toBe(201);
  const cid = (await data<{ id: string }>(res)).id;
  res = await call("GET", "/projects/proj-1/documents/PRD");
  expect((await data<{ comments: unknown[] }>(res)).comments).toHaveLength(1);
  // kinds are case-insensitive: the CLI and TUI say "prd" (live run: 404 on lowercase)
  for (const k of ["prd", "prd.md", "PRD.MD"])
    expect((await call("GET", `/projects/proj-1/documents/${k}`))!.status).toBe(200);

  res = await call("POST", "/projects/proj-1/documents/PRD/review", { action: "resolve", id: cid });
  expect((await data<{ resolved: string }>(res)).resolved).toBe(cid);
  res = await call("GET", "/projects/proj-1/documents/PRD");
  expect((await data<{ openRequests: number }>(res)).openRequests).toBe(0);
});

test("approve all three creates the sme_docs_approved checkpoint; approved docs resist edits", async () => {
  const { call, checkpoints, closed } = setup();
  for (const [kind, ok] of [
    ["PRD", PRD_OK],
    ["TA", TA_OK],
    ["DESIGN", DESIGN_OK],
  ] as const)
    await call("POST", `/projects/proj-1/documents/${kind}/review`, { action: "edit", content: ok });

  for (const kind of ["PRD", "TA"])
    expect(
      (
        await data<{ allApproved: boolean }>(
          await call("POST", `/projects/proj-1/documents/${kind}/review`, { action: "approve" }),
        )
      ).allApproved,
    ).toBe(false);

  const fin = await data<{ allApproved: boolean; checkpoint: string | null }>(
    await call("POST", "/projects/proj-1/documents/DESIGN/review", { action: "approve" }),
  );
  expect(fin.allApproved).toBe(true);
  expect(fin.checkpoint).toBe("ck-1");
  expect(checkpoints).toEqual(["sme_docs_approved"]);
  expect(closed).toEqual(["sme_doc_review"]); // stale "Changes requested" cards are answered

  const over = await call("POST", "/projects/proj-1/documents/PRD/review", { action: "edit", content: "overwrite" });
  expect(over!.status).toBe(409);
  expect((await data<{ approved: boolean }>(await call("GET", "/projects/proj-1/documents/PRD"))).approved).toBe(true);
});

test("request-changes reopens an approved doc and files an approval card", async () => {
  const { call, approvals } = setup();
  await call("POST", "/projects/proj-1/documents/PRD/review", { action: "edit", content: PRD_OK });
  await call("POST", "/projects/proj-1/documents/PRD/review", { action: "comment", section: "Users", text: "who?" });
  await call("POST", "/projects/proj-1/documents/PRD/review", { action: "approve" });
  const body = await data<{ approval: string; openRequests: number }>(
    await call("POST", "/projects/proj-1/documents/PRD/review", { action: "request-changes", text: "expand users" }),
  );
  expect(body.approval).toBe("apr-1");
  expect(body.openRequests).toBe(1);
  expect(approvals[0]!.kind).toBe("sme_doc_review");
  expect(approvals[0]!.payload.why).toBe("expand users");
  expect((await data<{ approved: boolean }>(await call("GET", "/projects/proj-1/documents/PRD"))).approved).toBe(false);
});

test("unknown action 404s", async () => {
  const { call } = setup();
  expect((await call("POST", "/projects/proj-1/documents/PRD/review", { action: "party" }))!.status).toBe(404);
});
