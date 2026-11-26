// "Zero new diagnostics before commit" (plan P10-12; TA §8.3). For each staged file a language server serves,
// error diagnostics are compared against the file's HEAD version (see LspManager.newErrors); any new one refuses
// the commit. Files without a server pass and are reported as `no_lsp:<lang>` (degraded, not blocking).
import { resolve } from "node:path";
import { lspFor } from "./manager.ts";

export const MAX_GATED_FILES = 20;

export interface GateResult {
  ok: boolean;
  newErrors: string[];
  degraded: string[];
}

type Git = (args: string[]) => { code: number; out: string };

export async function newDiagnosticsGate(root: string, git: Git): Promise<GateResult> {
  const out: GateResult = { ok: true, newErrors: [], degraded: [] };
  if (process.env.AF_NO_LSP === "1") return { ...out, degraded: ["no_lsp:disabled"] };
  const staged = git(["diff", "--staged", "--name-status", "--no-renames", "--diff-filter=AM"])
    .out.split("\n")
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 2) as [string, string][];
  const lsp = lspFor(root);
  const seen = new Set<string>();
  for (const [status, rel] of staged.slice(0, MAX_GATED_FILES)) {
    const file = resolve(root, rel);
    if (!lsp.serverFor(file)) continue;
    const base = status === "A" ? null : git(["show", `HEAD:${rel}`]);
    const r = await lsp.newErrors(file, base && base.code === 0 ? base.out : null);
    if (r.degraded) {
      const d = r.degraded.split(" ")[0]!;
      if (!seen.has(d)) out.degraded.push(d);
      seen.add(d);
      continue;
    }
    for (const e of r.errors) out.newErrors.push(e.replace(file, rel));
  }
  out.ok = out.newErrors.length === 0;
  return out;
}
