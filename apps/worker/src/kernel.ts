// Worker composition through the kernel registry (P12-15, TA §8.10 step 9): the sandbox provider plus the tool-side
// providers that inject it, chosen by the profile's preset (P12-16, profiles/presets/). The tool context reads
// sandbox + shell from here, and the LSP client launches through the kernel's `lsp` launcher, so a sandbox swap
// (kernel.swap(sandboxPlugin(...))) moves shell, PTY and LSP together.
import { applyPreset, type PresetDefinition } from "@agileforge/agents";
import { Kernel, type Plugin, type SandboxPolicy } from "@agileforge/kernel";
import { type SandboxKind, sandboxPlugin } from "@agileforge/sandbox";
import { editPlugin, lspPlugin, ptyPlugin, setLspLauncher, shellPlugin } from "@agileforge/tools";

/** No preset = every plugin (the behaviour before presets existed). */
export const FULL_PRESET: PresetDefinition = {
  id: "full",
  plugins: [{ name: "sandbox" }, { name: "shell" }, { name: "pty" }, { name: "lsp" }, { name: "edit-strategies" }],
};

export function composeKernel(
  kind: SandboxKind,
  policy: SandboxPolicy,
  preset: PresetDefinition = FULL_PRESET,
): Kernel {
  const k = new Kernel();
  k.onChange((key) => {
    if (key === "lsp") setLspLauncher(k.has("lsp") ? k.get("lsp") : null);
  });
  const plugins: Record<string, Plugin> = {
    sandbox: sandboxPlugin(kind, policy) as Plugin,
    shell: shellPlugin as Plugin,
    pty: ptyPlugin as Plugin,
    lsp: lspPlugin as Plugin,
    "edit-strategies": editPlugin as Plugin,
  };
  applyPreset(k, preset, plugins);
  return k;
}
