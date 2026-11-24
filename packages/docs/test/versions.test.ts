// Versions / review / diff (P8-16) against a Map-backed FsLike.
import { expect, test } from "bun:test";
import {
  approveDoc,
  DocReview,
  diffLines,
  type FsLike,
  getDoc,
  isApproved,
  nextVersion,
  putDoc,
  replaceSection,
  sectionNames,
  splitSections,
  unapproveDoc,
  versionPath,
} from "../src/index.ts";

class MemFs implements FsLike {
  files = new Map<string, string>();
  read(path: string): string | null {
    return this.files.get(path) ?? null;
  }
  write(path: string, content: string): void {
    this.files.set(path, content);
  }
  list(dir: string): string[] {
    return [...this.files.keys()].filter((f) => f.startsWith(dir + "/")).map((f) => f.slice(dir.length + 1));
  }
}

const DOC = ["# t", "## Problem", "p1", "p2", "## Goals", "g1"].join("\n");

test("putDoc versions every save; getDoc reads live or historical", () => {
  const fs = new MemFs();
  expect(nextVersion(fs, "PRD.md")).toBe(1);
  expect(putDoc(fs, "PRD.md", DOC)).toBe(1);
  expect(putDoc(fs, "PRD.md", DOC.replace("p1", "p1 edited"))).toBe(2);
  expect(nextVersion(fs, "PRD.md")).toBe(3);
  expect(fs.files.has(versionPath("PRD.md", 2))).toBe(true);
  expect(getDoc(fs, "PRD.md")).toBe(DOC.replace("p1", "p1 edited"));
  expect(getDoc(fs, "PRD.md", 1)).toBe(DOC);
  expect(getDoc(fs, "PRD.md", 9)).toBeNull();
});

test("approved docs are read-only until unapproved", () => {
  const fs = new MemFs();
  putDoc(fs, "PRD.md", DOC);
  expect(isApproved(fs, "PRD.md")).toBe(false);
  approveDoc(fs, "PRD.md");
  expect(isApproved(fs, "PRD.md")).toBe(true);
  expect(() => putDoc(fs, "PRD.md", "agent overwrite")).toThrow("approved doc is read-only: PRD.md");
  expect(() => unapproveDoc(fs, "DESIGN.md")).toThrow("not approved: DESIGN.md");
  unapproveDoc(fs, "PRD.md");
  expect(putDoc(fs, "PRD.md", "allowed again")).toBe(2);
});

test("section helpers preserve untouched sections byte-for-byte", () => {
  expect(sectionNames(DOC)).toEqual(["Problem", "Goals"]);
  expect(splitSections(DOC)[0]).toEqual({ heading: "", body: "# t" });
  const edited = replaceSection(DOC, "goals", "g2\n");
  expect(edited).toBe(["# t", "## Problem", "p1", "p2", "## Goals", "g2\n"].join("\n"));
  expect(() => replaceSection(DOC, "Nope", "x")).toThrow("no such section: Nope");
});

test("DocReview: comments are change requests until resolved", () => {
  const rv = new DocReview();
  const c = rv.comment("PRD.md", "Goals", "measure activation, not signups");
  expect(c.id).toBe("rc-1");
  rv.comment("DESIGN.md", "Screens", "add empty state");
  expect(rv.openRequests("PRD.md").map((x) => x.id)).toEqual(["rc-1"]);
  expect(rv.openRequests()).toHaveLength(2);
  rv.resolve("rc-1");
  expect(rv.openRequests()).toHaveLength(1);
  expect(() => rv.resolve("rc-9")).toThrow("no such comment: rc-9");
});

test("DocReview round-trips through JSON restore", () => {
  const rv = new DocReview();
  rv.comment("PRD.md", "Goals", "first");
  rv.resolve("rc-1");
  const rest = DocReview.restore(JSON.parse(JSON.stringify(rv.comments)));
  expect(rest.openRequests()).toEqual([]);
  const next = rest.comment("PRD.md", "Users", "second");
  expect(next.id).toBe("rc-2");
  expect(rest.openRequests("PRD.md").map((c) => c.id)).toEqual(["rc-2"]);
});

test("diffLines: empty for identical, hunks with context for changes", () => {
  expect(diffLines(DOC, DOC)).toEqual([]);
  const d = diffLines("a\nb\nc\nd\ne\nf\ng\nh", "a\nb\nc\nX\ne\nf\ng\nh");
  expect(d).toContain("-d");
  expect(d).toContain("+X");
  expect(d.filter((l) => l.startsWith("@@"))).toEqual(["@@ -1 +1 @@"]);
  const tail = diffLines("one\ntwo", "one\ntwo\nthree");
  expect(tail).toContain("+three");
  expect(tail.filter((l) => l.startsWith(" "))).toHaveLength(2);
});
