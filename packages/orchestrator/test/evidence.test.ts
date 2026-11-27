// Live-run fix: invented citations (doc:architecture.md, file:src/static/app.js in an empty repo) are not evidence.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evidenceVerifier } from "../src/evidence.ts";

test("citations resolve only to real files, uploaded docs/datasets, vault notes and graph nodes", () => {
  const repo = mkdtempSync(join(tmpdir(), "af-ev-"));
  mkdirSync(join(repo, "api"), { recursive: true });
  writeFileSync(join(repo, "api", "books.py"), "x");
  mkdirSync(join(repo, ".team-memory", "notes"), { recursive: true });
  writeFileSync(join(repo, ".team-memory", "notes", "sqlite-choice.md"), "# why sqlite");
  mkdirSync(join(repo, ".team-memory", "graph"), { recursive: true });
  writeFileSync(join(repo, ".team-memory", "graph", "graph.json"), '{"nodes":[{"id":"create_book"}]}');
  const ok = evidenceVerifier({
    repo,
    documents: [String.raw`C:\in\docs\api-style-guide.md`, "/in/docs/product-notes.md"],
    datasets: ["/in/datasets/seed_books.csv"],
    vault: join(repo, ".team-memory"),
    graphFile: join(repo, ".team-memory", "graph", "graph.json"),
  });
  const yes = [
    "file:api/books.py",
    "file:api/books.py:12",
    "doc:api-style-guide.md",
    "doc:product-notes",
    "doc:prd",
    "doc:kickoff",
    "dataset:seed_books.csv",
    "dataset:seed_books",
    "memory:sqlite-choice",
    "graph:create_book",
    "constraint:no-build-step",
  ];
  const no = [
    "doc:architecture.md",
    "file:src/static/app.js",
    "file:../../etc/passwd",
    "dataset:orders.parquet",
    "memory:streaming-core",
    "graph:streamEngine",
    "url:https://x",
    "doc:",
  ];
  expect(yes.filter((r) => !ok(r))).toEqual([]);
  expect(no.filter((r) => ok(r))).toEqual([]);
});
