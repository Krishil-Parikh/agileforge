// P12-04: palette fuzzy search, recents, Tab completion of arguments and command names.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  completeLine,
  fuzzyScore,
  loadRecents,
  type PaletteSources,
  paletteItems,
  pushRecent,
  searchPalette,
} from "../src/keys/palette.ts";

const src: PaletteSources = {
  agents: [
    { id: "dev-be-01", role: "developer", status: "working" },
    { id: "dev-fe-01", role: "developer" },
  ],
  tasks: [{ id: "T-014", title: "orders api", stage: "working" }],
  checkpoints: [{ id: "ckpt_01", label: "After kickoff debate" }],
  approvals: [{ id: "apr_9", title: "install docker" }],
};

test("fuzzy: prefix beats subsequence beats nothing; word starts help", () => {
  expect(fuzzyScore("ag", "agent message")).toBeGreaterThan(fuzzyScore("ag", "manage"));
  expect(fuzzyScore("amsg", "agent message")).toBeGreaterThan(0);
  expect(fuzzyScore("zz", "agent message")).toBe(-1);
});

test("search covers commands, agents, tasks, checkpoints and docs; recents come first on an empty query", () => {
  const items = paletteItems(src, ["/qa run"]);
  expect(searchPalette(items, "")[0]).toMatchObject({ kind: "recent", line: "/qa run" });
  expect(searchPalette(items, "reassign")[0]).toMatchObject({ kind: "command", line: "/reassign", needsArgs: true });
  expect(searchPalette(items, "dev-fe")[0]).toMatchObject({ kind: "agent", line: ":dev-fe-01 " });
  expect(searchPalette(items, "T-014")[0]).toMatchObject({ kind: "task", line: "/retry T-014" });
  expect(searchPalette(items, "kickoff")[0]).toMatchObject({ kind: "checkpoint", line: "/restart ckpt_01" });
  expect(searchPalette(items, "design").some((i) => i.line === "/docs open design")).toBe(true);
});

test("Tab completes the argument being typed from the right source", () => {
  expect(completeLine("/reassign T-", src)).toBe("/reassign T-014 ");
  expect(completeLine("/reassign T-014 dev-f", src)).toBe("/reassign T-014 dev-fe-01 ");
  expect(completeLine("/reassign T-014 dev-", src)).toBe("/reassign T-014 dev-"); // ambiguous: unchanged
  expect(completeLine("/agent mode dev-be-01 debu", src)).toBe("/agent mode dev-be-01 debugging ");
  expect(completeLine("/approve ", src)).toBe("/approve apr_9 ");
  expect(completeLine("/standu", src)).toBe("/standup now ");
});

test("recents persist, newest first, deduplicated", () => {
  const f = join(mkdtempSync(join(tmpdir(), "af-rec-")), "recents.json");
  pushRecent("/qa run", f);
  pushRecent("/verify", f);
  pushRecent("/qa run", f);
  expect(loadRecents(f)).toEqual(["/qa run", "/verify"]);
});
