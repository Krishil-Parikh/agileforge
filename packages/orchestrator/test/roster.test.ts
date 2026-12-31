// Roster rules + lane/skill assignment (plan P8-08, TA §14.2–14.3).
import { expect, test } from "bun:test";
import { loadSkills, SKILLS_DIR } from "@agileforge/memory";
import {
  type ComplexitySignals,
  developersFor,
  maxParallelFor,
  proposeRoster,
  scoreComplexity,
  statedTags,
} from "../src/index.ts";

const skills = loadSkills([SKILLS_DIR]).skills.map((s) => ({ name: s.name, stackTags: s.stackTags }));
const sig = (over: Partial<ComplexitySignals>): ComplexitySignals => ({
  layers: [],
  files: 0,
  lines: 0,
  coupling: null,
  tables: 0,
  datasets: 0,
  migrations: 0,
  integrations: [],
  infra: [],
  extractor: "keywords",
  ...over,
});
const withScore = (score: number, over: Partial<ComplexitySignals> = {}) => ({ ...scoreComplexity(sig(over)), score });

test("TA §14.2 table: developers and parallelism per score band", () => {
  expect([0, 2.9, 3, 5.9, 6, 8.4, 8.5, 10].map(developersFor)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
  expect(maxParallelFor(2, null).max).toBe(1);
  expect(maxParallelFor(5, null).max).toBe(2);
  expect(maxParallelFor(7, null).max).toBe(3);
  expect(maxParallelFor(9, null).max).toBe(3);
  expect(maxParallelFor(9, null, { separateRoots: true }).max).toBe(4);
});

test("coupling lowers parallelism instead of adding developers", () => {
  const loose = proposeRoster({ complexity: withScore(7, { coupling: 0.1 }), tags: [], lanes: {}, skills });
  const mid = proposeRoster({ complexity: withScore(7, { coupling: 0.35 }), tags: [], lanes: {}, skills });
  const tight = proposeRoster({ complexity: withScore(7, { coupling: 0.6 }), tags: [], lanes: {}, skills });
  expect([loose.developers, mid.developers, tight.developers]).toEqual([3, 3, 3]);
  expect([loose.maxParallel, mid.maxParallel, tight.maxParallel]).toEqual([3, 2, 1]);
  expect(loose.couplingNote).toBeNull();
  expect(tight.couplingNote).toContain("sequentially");
});

test("low score: one full-stack developer, SM + QA + Verifier, no architect", () => {
  const r = proposeRoster({
    complexity: withScore(2, { layers: ["ui", "api"] }),
    tags: ["react", "fastapi", "python", "pytest"],
    lanes: { frontend: ["react"], backend: ["fastapi"] },
    skills,
  });
  expect(r.seats.map((s) => s.id)).toEqual(["sm-01", "dev-fs-01", "qa-01", "verifier-01"]);
  const dev = r.seats.find((s) => s.role === "developer")!;
  expect(dev.lane).toBe("fullstack");
  expect(dev.skills).toContain("frontend-react");
  expect(dev.skills).toContain("backend-fastapi");
  expect(r.seats.find((s) => s.id === "qa-01")!.skills).toEqual(["testing-playwright", "testing-pytest"]);
});

test("medium score: FE + BE with matching skills, architect gets docs-mermaid, ≤2 secondary skills", () => {
  const r = proposeRoster({
    complexity: withScore(4.5, { layers: ["ui", "api", "db"] }),
    tags: ["nextjs", "react", "hono", "postgres", "typescript", "playwright"],
    lanes: { frontend: ["nextjs", "react", "playwright"], backend: ["hono"], data: ["postgres"] },
    skills,
  });
  const devs = r.seats.filter((s) => s.role === "developer");
  expect(devs.map((d) => [d.id, d.lane])).toEqual([
    ["dev-fe-01", "frontend"],
    ["dev-be-01", "backend"],
  ]);
  expect(devs[0]!.skills.slice(0, 2)).toEqual(["frontend-nextjs", "frontend-react"]);
  expect(devs[1]!.skills[0]).toBe("backend-node-hono");
  // data lane has no primary owner → it becomes a secondary skill of someone
  expect(devs.some((d) => d.skills.includes("db-postgres-migrations"))).toBe(true);
  for (const d of devs) {
    const primary = d.skills.filter((s) => s.startsWith(d.lane === "frontend" ? "frontend" : "backend"));
    expect(d.skills.length - primary.length).toBeLessThanOrEqual(2);
  }
  expect(r.seats.find((s) => s.role === "architect")!.skills).toEqual(["docs-mermaid"]);
  expect(r.seats.find((s) => s.id === "qa-01")!.skills).toEqual(["testing-playwright"]);
});

test("greenfield: lanes from the problem's layers, default skills; more devs than lanes doubles the busiest lane", () => {
  const r = proposeRoster({ complexity: withScore(9, { layers: ["api", "data_ml"] }), tags: [], lanes: {}, skills });
  const devs = r.seats.filter((s) => s.role === "developer");
  expect(devs).toHaveLength(4);
  expect(new Set(devs.map((d) => d.lane))).toEqual(new Set(["backend", "data"]));
  expect(devs.find((d) => d.lane === "data")!.skills).toContain("ml-pytorch-training");
  expect(new Set(devs.map((d) => d.id)).size).toBe(4);
  expect(devs.some((d) => d.displayName.endsWith(" 2"))).toBe(true);
});

test("parallelism follows the staffed team (wizard maxDevelopers, +/− edits), coupling still lowers it", async () => {
  const { applyEdits } = await import("../src/index.ts");
  expect(maxParallelFor(2, null, { developers: 2 }).max).toBe(2);
  expect(maxParallelFor(2, 0.6, { developers: 2 }).max).toBe(1);
  const signals: ComplexitySignals = {
    layers: ["ui", "api"],
    files: 0,
    lines: 0,
    coupling: null,
    tables: 0,
    datasets: 0,
    migrations: 0,
    integrations: [],
    infra: [],
    extractor: "llm",
  };
  const r = proposeRoster({ complexity: scoreComplexity(signals), tags: [], lanes: {}, skills: [], developers: 2 });
  expect([r.developers, r.maxParallel]).toEqual([2, 2]);
  expect(r.seats.filter((s) => s.role === "developer").map((s) => s.lane)).toEqual(["frontend", "backend"]);
  const grown = applyEdits(r, [{ action: "add_developer" }]);
  expect([grown.developers, grown.maxParallel]).toEqual([3, 3]);
  const shrunk = applyEdits(r, [{ action: "remove_developer" }]);
  expect([shrunk.developers, shrunk.maxParallel]).toEqual([1, 1]);
});

test("an empty repository takes its stack from the problem statement", () => {
  expect(statedTags("A Python CLI, tested with pytest.")).toEqual(["python", "pytest"]);
  expect(statedTags("A web shop")).toEqual([]);
});
