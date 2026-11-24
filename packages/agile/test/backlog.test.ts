// Backlog generation (P9-01, TA §16.1): schema validation, REQ coverage, dependency sanity, repair retry.
import { expect, test } from "bun:test";
import { z } from "zod";
import { type BacklogHost, BacklogSchema, buildBacklog, validateBacklog } from "../src/index.ts";

const PRD = "## Requirements\n### REQ-001: Place order\nx\n### REQ-002: Cancel order\nx\n";

const task = (over: object = {}) => ({
  id: "T-001",
  title: "orders api",
  req_ids: ["REQ-001", "REQ-002"],
  lane: "backend",
  depends_on: [],
  contracts: [],
  allowed_paths: ["api/src/orders/**"],
  acceptance: ["POST /orders returns 201"],
  estimate: "M",
  ...over,
});

const backlog = (tasks: object[]) => ({
  epics: [{ id: "E-1", title: "Orders", stories: [{ id: "S-1", title: "Placing", req_ids: [], tasks }] }],
});

function host(script: unknown[]): BacklogHost & { prompts: string[] } {
  const prompts: string[] = [];
  let i = 0;
  return {
    prompts,
    async structured(prompt, schema) {
      prompts.push(prompt);
      return schema.parse(script[i++] ?? script[script.length - 1]);
    },
    render: (name, vars) => `${name}::${Object.keys(vars).join(",")}`,
  };
}

test("validateBacklog catches uncovered REQs, duplicates and dangling depends_on", () => {
  const ok = BacklogSchema.parse(backlog([task(), task({ id: "T-002", depends_on: ["T-001"], title: "orders ui" })]));
  expect(validateBacklog(ok, PRD)).toEqual([]);
  const dup = BacklogSchema.parse(backlog([task(), task()]));
  expect(validateBacklog(dup, PRD)).toContain("duplicate task id T-001");
  const dangling = BacklogSchema.parse(backlog([task({ depends_on: ["T-099"] })]));
  expect(validateBacklog(dangling, PRD)).toContain("T-001 depends_on unknown task T-099");
  const uncovered = BacklogSchema.parse(backlog([task({ req_ids: ["REQ-001"] })]));
  expect(validateBacklog(uncovered, PRD)).toEqual(["REQ-002 is not covered by any task"]);
});

test("buildBacklog: clean first attempt, no repair call", async () => {
  const h = host([backlog([task()])]);
  const b = await buildBacklog(h, {
    projectName: "shop",
    prd: PRD,
    decisions: "DB → postgres",
    constraints: "constraint:C-1",
    lanes: "backend, frontend",
  });
  expect(b.tasks().map((t) => t.id)).toEqual(["T-001"]);
  expect(h.prompts).toHaveLength(1);
  expect(h.prompts[0]).toBe("backlog::project.name,prd,decisions,constraints,lanes");
});

test("buildBacklog: repair retry lists the violations and adopts the fixed backlog", async () => {
  const bad = backlog([task({ req_ids: ["REQ-001"] })]);
  const good = backlog([task(), task({ id: "T-002", title: "cancel flow", req_ids: ["REQ-002"] })]);
  const h = host([bad, good]);
  const b = await buildBacklog(h, {
    projectName: "shop",
    prd: PRD,
    decisions: "",
    constraints: "",
    lanes: "",
  });
  expect(h.prompts).toHaveLength(2);
  expect(h.prompts[1]).toContain("REQ-002 is not covered by any task");
  expect(b.tasks().map((t) => t.id)).toEqual(["T-001", "T-002"]);
});

test("buildBacklog: still invalid after repair throws", async () => {
  const bad = backlog([task({ req_ids: [] })]);
  const h = host([bad, bad]);
  await expect(
    buildBacklog(h, { projectName: "s", prd: PRD, decisions: "", constraints: "", lanes: "" }),
  ).rejects.toThrow(/still invalid after repair/);
});

test("zod layer: task cards need allowed_paths, acceptance and T-\\d{3} ids", () => {
  expect(() => BacklogSchema.parse(backlog([task({ allowed_paths: [] })]))).toThrow(/allowed_paths/);
  expect(() => BacklogSchema.parse(backlog([task({ acceptance: [] })]))).toThrow(/acceptance/);
  expect(() => BacklogSchema.parse(backlog([task({ id: "T-1" })]))).toThrow(/T-014/);
  expect(() => BacklogSchema.parse(backlog([task({ estimate: "L" })]))).not.toThrow();
  void z;
});
