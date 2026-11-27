// Live-run fix: an uploaded dataset outside the repo is copied into it, so code never hard-codes the SME's folder.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importDataset } from "../src/pipeline.ts";

test("outside files land in datasets/ with a repo-relative path; files already in the repo stay put", () => {
  const repo = mkdtempSync(join(tmpdir(), "af-ds-repo-"));
  const outside = mkdtempSync(join(tmpdir(), "af-ds-in-"));
  writeFileSync(join(outside, "seed_books.csv"), "title,author\nDune,Frank Herbert\n");

  const a = importDataset(repo, join(outside, "seed_books.csv"));
  expect(a.rel).toBe("datasets/seed_books.csv");
  expect(a.abs).toBe(join(repo, "datasets", "seed_books.csv"));
  expect(readFileSync(a.abs, "utf8")).toContain("Dune");
  // idempotent: a second ingest keeps the copy (the team may have committed fixes to it)
  writeFileSync(a.abs, "edited");
  importDataset(repo, join(outside, "seed_books.csv"));
  expect(readFileSync(a.abs, "utf8")).toBe("edited");

  mkdirSync(join(repo, "data"));
  writeFileSync(join(repo, "data", "x.csv"), "a\n1\n");
  expect(importDataset(repo, join(repo, "data", "x.csv"))).toEqual({
    abs: join(repo, "data", "x.csv"),
    rel: "data/x.csv",
  });
  expect(importDataset(repo, "data/x.csv").rel).toBe("data/x.csv");
  expect(existsSync(join(repo, "datasets", "x.csv"))).toBe(false);
});
