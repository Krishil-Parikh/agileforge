// P12-15: the worker's kernel — the shell tool runs through the kernel shell; a sandbox swap moves shell/PTY/LSP.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { agentPolicy, sandboxPlugin } from "@agileforge/sandbox";
import { composeKernel } from "../src/kernel.ts";

test("composeKernel provides sandbox, shell, pty, lsp and edit strategies; swap moves the launchers", async () => {
  const wt = mkdtempSync(`${tmpdir()}/af-k-`);
  const policy = agentPolicy({ worktree: wt, privateDir: `${wt}/.p`, otherPrivateDirs: [] });
  const k = composeKernel("none", policy);
  expect(k.inventory().map((r) => [r.name, r.active])).toEqual([
    ["shell", true],
    ["pty", true],
    ["lsp", true],
    ["edit-strategies", true],
    ["sandbox-none", true],
  ]);
  const r = await k.get("shell").run("echo kernel-ok", { cwd: wt });
  expect(r.stdout).toContain("kernel-ok");
  expect(k.get("lsp").argv("pyright-langserver", ["--stdio"])).toEqual(["pyright-langserver", "--stdio"]);
  expect(k.get("edit").names()).toEqual(["hashline", "replace"]);
  const gen = k.inventory().find((x) => x.name === "lsp")!.generation;
  k.swap(sandboxPlugin("none", policy)); // same kind, new provider instance
  expect(k.inventory().find((x) => x.name === "lsp")!.generation).toBe(gen + 1);
  k.dispose();
});
