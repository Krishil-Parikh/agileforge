// Runs an approved install recipe in a visible, streamed pane, verifies, and tries the next recipe (max 2)
// (TA §21.2). Nothing here runs without an `env_install` approval — the caller enforces that.

import { type Recipe, recipesFor } from "./recipes.ts";
import { checkTool } from "./scan.ts";
import { toolById } from "./tools.ts";

export interface InstallAttempt {
  recipe: Recipe;
  exitCode: number | null;
  output: string;
  verified: boolean;
}

export interface InstallResult {
  tool: string;
  ok: boolean;
  attempts: InstallAttempt[];
  version: string | null;
}

function shell(command: string): string[] {
  if (process.platform === "win32") return ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command];
  return ["/bin/sh", "-c", command];
}

export async function install(
  tool: string,
  opts: {
    onOutput?: (chunk: string) => void;
    maxRecipes?: number;
    signal?: AbortSignal;
    recipes?: Recipe[];
    verify?: () => boolean;
  } = {},
): Promise<InstallResult> {
  const recipes = (opts.recipes ?? recipesFor(tool)).slice(0, opts.maxRecipes ?? 2);
  const attempts: InstallAttempt[] = [];
  const spec = toolById(tool);
  const verify = opts.verify ?? (() => (spec ? checkTool(spec).status === "ok" : false));
  for (const recipe of recipes) {
    opts.onOutput?.(`$ ${recipe.command}\n`);
    const p = Bun.spawn(shell(recipe.command), { stdout: "pipe", stderr: "pipe", windowsHide: true });
    opts.signal?.addEventListener("abort", () => p.kill());
    let output = "";
    const pump = async (s: ReadableStream<Uint8Array>) => {
      const dec = new TextDecoder();
      for await (const c of s) {
        const t = dec.decode(c, { stream: true });
        output += t;
        opts.onOutput?.(t);
      }
    };
    await Promise.all([pump(p.stdout), pump(p.stderr)]);
    const exitCode = await p.exited;
    const verified = exitCode === 0 && verify();
    attempts.push({ recipe, exitCode, output: output.slice(-20_000), verified });
    if (verified) {
      const c = spec ? checkTool(spec) : null;
      return { tool, ok: true, attempts, version: c?.version ?? null };
    }
  }
  return { tool, ok: false, attempts, version: null };
}
