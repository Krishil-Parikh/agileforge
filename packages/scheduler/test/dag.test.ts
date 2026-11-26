// Task DAG (P9-02, TA §16.2–16.3): cycles, ready set, parallel batches by path + contract state.
import { expect, test } from "bun:test";
import {
  buildDag,
  DagCycleError,
  DagUnknownDepError,
  impacted,
  layers,
  parallelBatch,
  pathsOverlap,
  readySet,
} from "../src/index.ts";

const t = (id: string, over: Partial<{ deps: string[]; paths: string[]; contracts: string[] }> = {}) => ({
  id,
  depends_on: over.deps ?? [],
  allowed_paths: over.paths ?? [`src/${id}/**`],
  contracts: over.contracts ?? [],
});

const chain = () => buildDag([t("T-001"), t("T-002", { deps: ["T-001"] }), t("T-003", { deps: ["T-002"] })]);

test("buildDag: topological order, unknown deps and cycles rejected", () => {
  expect(chain().order).toEqual(["T-001", "T-002", "T-003"]);
  expect(() => buildDag([t("T-001", { deps: ["T-009"] })])).toThrow(DagUnknownDepError);
  expect(() => buildDag([t("A", { deps: ["B"] }), t("B", { deps: ["A"] })])).toThrow(DagCycleError);
  expect(() => buildDag([t("A", { deps: ["A"] })])).toThrow(/cycle among: A/);
});

test("readySet: only deps-merged tasks; working/blocked excluded", () => {
  const dag = buildDag([t("A"), t("B", { deps: ["A"] }), t("C")]);
  expect(
    readySet(
      dag,
      new Map([
        ["A", "pending"],
        ["B", "pending"],
        ["C", "pending"],
      ]),
    ),
  ).toEqual(["A", "C"]);
  expect(
    readySet(
      dag,
      new Map([
        ["A", "merged"],
        ["B", "pending"],
        ["C", "working"],
      ]),
    ),
  ).toEqual(["B"]);
  expect(
    readySet(
      dag,
      new Map([
        ["A", "merged"],
        ["B", "blocked"],
        ["C", "merged"],
      ]),
    ),
  ).toEqual([]);
});

test("pathsOverlap: prefix globs, same dir star patterns, disjoint roots", () => {
  expect(pathsOverlap(["api/src/orders/**"], ["api/src/orders/repo.ts"])).toBe(true);
  expect(pathsOverlap(["api/src/orders/**"], ["api/src/payments/**"])).toBe(false);
  expect(pathsOverlap(["api/src/orders"], ["api/src/orders/**"])).toBe(true);
  expect(pathsOverlap(["test/*.spec.ts"], ["test/a.spec.ts"])).toBe(true);
  expect(pathsOverlap(["a/x"], ["b/x"])).toBe(false);
});

test("parallelBatch: path-disjoint joins, shared paths excluded, agreed contract unblocks §16.2", () => {
  const dag = buildDag([
    t("BE", { paths: ["api/src/orders/**"], contracts: ["orders-api-v1"] }),
    t("FE", { paths: ["web/src/orders/**"], contracts: ["orders-api-v1"] }),
    t("X", { paths: ["api/src/orders/internal/**"] }),
  ]);
  // contract unagreed → only BE starts (FE blocked by the contract, X by the path clash).
  expect(parallelBatch(dag, ["BE", "FE", "X"], () => ({ "orders-api-v1": "proposed" }))).toEqual(["BE"]);
  // agreed → BE + FE in parallel; X still clashes with BE paths.
  expect(parallelBatch(dag, ["BE", "FE", "X"], () => ({ "orders-api-v1": "agreed" }))).toEqual(["BE", "FE"]);
  // no contracts at all → only path disjointness decides.
  const dag2 = buildDag([t("P", { paths: ["a/**"] }), t("Q", { paths: ["b/**"] })]);
  expect(parallelBatch(dag2, ["P", "Q"])).toEqual(["P", "Q"]);
});

test("impacted + layers", () => {
  const dag = chain();
  expect(impacted(dag, "T-001")).toEqual(["T-002", "T-003"]);
  expect(impacted(dag, "T-003")).toEqual([]);
  expect([...layers(dag).entries()]).toEqual([
    ["T-001", 0],
    ["T-002", 1],
    ["T-003", 2],
  ]);
  const diamond = buildDag([t("A"), t("B", { deps: ["A"] }), t("C", { deps: ["A"] }), t("D", { deps: ["B", "C"] })]);
  expect(layers(diamond).get("D")).toBe(2);
});

test("parallelBatch: running tasks count as batch members (the pair rule holds across ticks)", () => {
  const dag = buildDag([
    t("BE", { paths: ["api/**"], contracts: ["orders-api-v1"] }),
    t("FE", { paths: ["web/**"], contracts: ["orders-api-v1"] }),
    t("Y", { paths: ["api/util/**"] }),
  ]);
  // BE already running; next tick FE alone is ready — still blocked while the contract is only proposed.
  expect(parallelBatch(dag, ["FE"], () => ({ "orders-api-v1": "proposed" }), ["BE"])).toEqual([]);
  expect(parallelBatch(dag, ["FE"], () => ({ "orders-api-v1": "agreed" }), ["BE"])).toEqual(["FE"]);
  // a running task's paths block an overlapping newcomer too
  expect(parallelBatch(dag, ["Y"], () => ({}), ["BE"])).toEqual([]);
});
