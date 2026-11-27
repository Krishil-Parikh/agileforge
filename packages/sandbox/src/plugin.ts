// The sandbox Service Provider (P12-15; seam roles from deepseek-harness capability-seams, see packages/kernel):
// provides `sandbox`. Swapping this plugin (srt ⇄ docker ⇄ none) restarts every plugin that injects `sandbox` —
// shell, PTY and LSP launchers — so nothing keeps running against the old confinement.
import type { Plugin, SandboxPolicy } from "@agileforge/kernel";
import { createSandbox, type SandboxKind } from "./select.ts";

export function sandboxPlugin(kind: SandboxKind, policy: SandboxPolicy): Plugin<"sandbox"> {
  return {
    name: `sandbox-${kind}`,
    provides: "sandbox",
    apply: () => createSandbox(kind, policy),
  };
}
