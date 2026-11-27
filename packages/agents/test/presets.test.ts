// P12-16: the four built-in presets load and validate; row problems are reported; profiles reference real presets.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Kernel, type Plugin } from "@agileforge/kernel";
import { applyPreset, entryListProblem, loadPresets, loadProfiles, PROFILES_DIR, parsePreset } from "../src/index.ts";

const presets = () => loadPresets([join(PROFILES_DIR, "presets")]);
const on = (id: string) =>
  presets()
    .get(id)!
    .plugins.filter((r) => !r.disabled)
    .map((r) => r.name);

test("developer, reviewer, qa, verifier presets: ordered, valid, the right bundles", () => {
  expect([...presets().keys()]).toEqual(["developer", "reviewer", "qa", "verifier"]);
  expect(on("developer")).toEqual(["sandbox", "shell", "pty", "lsp", "edit-strategies"]);
  expect(on("reviewer")).toEqual(["sandbox", "shell", "lsp"]);
  expect(on("qa")).toEqual(["sandbox", "shell", "pty", "lsp", "edit-strategies"]);
  expect(on("verifier")).toEqual(["sandbox", "shell", "pty"]);
});

test("row validation (upstream entryListProblem) plus required sandbox + shell", () => {
  expect(entryListProblem("x")).toContain("top-level list");
  expect(entryListProblem([{ name: "" }])).toContain("row 1 names no plugin");
  expect(entryListProblem([7])).toContain("row 1 is not a plugin row");
  expect(entryListProblem([{ name: "sandbox" }, { name: "sandbox" }])).toContain("repeats");
  expect(entryListProblem([{ name: "sandbox" }, { name: "shell", disabled: true }])).toContain(
    '"shell" plugin must be enabled',
  );
  expect(entryListProblem([{ name: "sandbox" }, { name: "shell" }])).toBeUndefined();
  expect(() => parsePreset("plugins: []")).toThrow(/needs an "id"/);
});

test("applyPreset registers enabled rows only and rejects unknown plugin names", () => {
  const k = new Kernel();
  const mk = (name: string, provides: "sandbox" | "shell" | "pty"): Plugin =>
    ({ name, provides, apply: () => ({ kind: "none" }) as never }) as Plugin;
  const table = { sandbox: mk("sandbox", "sandbox"), shell: mk("shell", "shell"), pty: mk("pty", "pty") };
  expect(
    applyPreset(
      k,
      { id: "t", plugins: [{ name: "sandbox" }, { name: "shell" }, { name: "pty", disabled: true }] },
      table,
    ),
  ).toEqual(["sandbox", "shell"]);
  expect(k.has("pty")).toBe(false);
  expect(() => applyPreset(new Kernel(), { id: "x", plugins: [{ name: "sandbox" }, { name: "gpu" }] }, table)).toThrow(
    /no plugin named gpu/,
  );
});

test("every profile's preset exists", () => {
  const ids = new Set(presets().keys());
  for (const p of loadProfiles([PROFILES_DIR]).values()) if (p.preset) expect(ids.has(p.preset), p.id).toBe(true);
  expect(loadProfiles([PROFILES_DIR]).get("developer")!.preset).toBe("developer");
});
