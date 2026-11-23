// Complexity score (plan P8-07, TA §14.1).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "@agileforge/gitops";
import { fake } from "@agileforge/llm";
import { computeComplexity, graphCoupling, keywordShape, measureRepo, scoreComplexity, WEIGHTS } from "../src/index.ts";
import { fakeLLM } from "./fake-llm.ts";

const base = {
  layers: [] as never[],
  files: 0,
  lines: 0,
  coupling: null,
  tables: 0,
  datasets: 0,
  migrations: 0,
  integrations: [],
  infra: [],
  extractor: "keywords" as const,
};

test("weights sum to 1 and the score is bounded 0–10", () => {
  expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  expect(scoreComplexity(base).score).toBe(0);
  const max = scoreComplexity({
    layers: ["ui", "api", "db", "data_ml", "infra"],
    files: 50_000,
    lines: 5_000_000,
    coupling: 0.9,
    tables: 200,
    datasets: 20,
    migrations: 100,
    integrations: ["a", "b", "c", "d", "e", "f"],
    infra: ["containers", "ci", "kubernetes", "cloud"],
    extractor: "llm",
  });
  expect(max.score).toBe(10);
  // A small CRUD app (UI + API + DB, a few tables, docker) lands in the 3–6 band → 2 developers.
  const crud = scoreComplexity({
    ...base,
    layers: ["ui", "api", "db"],
    files: 60,
    lines: 4000,
    coupling: 0.15,
    tables: 5,
    integrations: ["auth"],
    infra: ["containers"],
  });
  expect(crud.score).toBeGreaterThan(3);
  expect(crud.score).toBeLessThan(6);
  expect(crud.parts.layers.points).toBeCloseTo(1.5);
});

test("measured signals: code files/lines, DDL tables, migrations, infra, coupling", () => {
  const repo = mkdtempSync(join(tmpdir(), "af-cx-"));
  git(repo, ["init", "-q"]);
  mkdirSync(join(repo, "db", "migrations"), { recursive: true });
  mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
  writeFileSync(join(repo, "app.py"), "class User(Model):\n    pass\n__tablename__ = 'orders'\n");
  writeFileSync(
    join(repo, "db", "migrations", "001.sql"),
    "CREATE TABLE users (id int);\ncreate table if not exists items (id int);\n",
  );
  writeFileSync(join(repo, "Dockerfile"), "FROM python:3.12\n");
  writeFileSync(join(repo, ".github", "workflows", "ci.yml"), "on: push\n");
  const m = measureRepo(repo, {
    languages: {},
    tags: ["docker", "github-actions", "fastapi"],
    manifests: [],
    lanes: { backend: ["fastapi"], infra: ["docker"] },
  });
  expect(m.files).toBe(1);
  expect(m.lines).toBe(4);
  expect(m.tables).toBe(4); // users, items, orders, user
  expect(m.migrations).toBe(1);
  expect(m.infra).toEqual(["ci", "containers"]);
  expect(m.layers).toEqual(expect.arrayContaining(["api", "db", "infra"]));
  const gf = join(repo, "g.json");
  writeFileSync(
    gf,
    JSON.stringify({
      nodes: [
        { id: "a", community: 0 },
        { id: "b", community: 0 },
        { id: "c", community: 1 },
      ],
      links: [
        { source: "a", target: "b" },
        { source: "a", target: "c" },
        { source: "b", target: "c" },
        { source: "a", target: "zz" },
      ],
    }),
  );
  expect(graphCoupling(gf)).toBeCloseTo(2 / 3);
  expect(graphCoupling(join(repo, "missing.json"))).toBeNull();
});

test("problem shape: utility structured output, keyword fallback when the model fails", async () => {
  expect(keywordShape("A web dashboard with Stripe checkout and login with Google, deployed on AWS")).toEqual({
    layers: ["ui", "infra"],
    integrations: ["payments", "auth"],
  });
  const repo = mkdtempSync(join(tmpdir(), "af-cx2-"));
  const { llm } = fakeLLM([fake.text('{"layers":["ui","api","db"],"integrations":["stripe"]}')]);
  const c = await computeComplexity({ repo, problem: "shop", projectId: "p", llm });
  expect(c.signals.extractor).toBe("llm");
  expect(c.signals.layers).toEqual(["ui", "api", "db"]);
  expect(c.signals.integrations).toEqual(["stripe"]);
  const { llm: llm2 } = fakeLLM([fake.error("auth")], { onExhausted: "repeat_last" });
  const k = await computeComplexity({ repo, problem: "A REST API backed by Postgres", projectId: "p", llm: llm2 });
  expect(k.signals.extractor).toBe("keywords");
  expect(k.signals.layers).toEqual(["api", "db"]);
});
