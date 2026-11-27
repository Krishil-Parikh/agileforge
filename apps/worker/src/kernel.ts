// Worker composition through the kernel registry (P12-15, TA §8.10 step 9): the sandbox provider plus the tool-side
// providers that inject it. The tool context reads sandbox + shell from here, and the LSP client launches through the
// kernel's `lsp` launcher, so a sandbox swap (kernel.swap(sandboxPlugin(...))) moves shell, PTY and LSP together.
import { Kernel, type SandboxPolicy } from "@agileforge/kernel";
import { type SandboxKind, sandboxPlugin } from "@agileforge/sandbox";
import { registerToolPlugins, setLspLauncher } from "@agileforge/tools";

export function composeKernel(kind: SandboxKind, policy: SandboxPolicy): Kernel {
  const k = new Kernel();
  registerToolPlugins(k);
  k.onChange((key) => {
    if (key === "lsp") setLspLauncher(k.has("lsp") ? k.get("lsp") : null);
  });
  k.plugin(sandboxPlugin(kind, policy));
  return k;
}
