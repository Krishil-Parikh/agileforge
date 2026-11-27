// Live-run fix: doc authors saw only dataset names, so the PRD dropped every data rule from the SME's uploaded notes.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { smeMaterials } from "../src/docs-phase.ts";
import type { ProjectRuntime } from "../src/hub.ts";

test("SME documents and dataset profiles reach doc authors, frontmatter stripped, capped", () => {
  const repo = mkdtempSync(join(tmpdir(), "af-sme-"));
  const vault = join(repo, ".team-memory");
  mkdirSync(join(vault, "sources", "originals"), { recursive: true });
  mkdirSync(join(vault, "datasets"), { recursive: true });
  writeFileSync(
    join(vault, "sources", "product-notes.md"),
    "---\nid: src-product-notes\ntype: source\n---\n\n# notes\n- an empty `status` means `want`\n",
  );
  writeFileSync(join(vault, "sources", "originals", "product-notes.md"), "RAW ORIGINAL");
  writeFileSync(join(vault, "datasets", "seed_books.md"), `---\nid: d\n---\n# Dataset: seed_books\n${"x".repeat(50)}`);
  const rt = { project: { repo_path: repo } } as unknown as ProjectRuntime;

  const all = smeMaterials(rt);
  expect(all).toContain("### SME document: product-notes");
  expect(all).toContain("an empty `status` means `want`");
  expect(all).toContain("### Dataset profile: seed_books");
  expect(all).not.toContain("id: src-product-notes");
  expect(all).not.toContain("RAW ORIGINAL");

  const capped = smeMaterials(rt, 20);
  expect(capped).toContain("…(truncated)");
  expect(smeMaterials({ project: { repo_path: join(repo, "nope") } } as unknown as ProjectRuntime)).toBe("");
});
