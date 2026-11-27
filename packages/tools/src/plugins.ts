// Tool-side Service Providers (P12-15): shell, PTY and LSP launchers inject `sandbox`, so they are rebuilt whenever
// the sandbox is swapped (the dsh-bash-sandbox pattern: the executor confines through ctx.sandbox, never by itself);
// `edit` is the registry of edit strategies the model can be given. Behaviour is unchanged from the direct calls they
// replace: shell/PTY delegate to sandbox.spawn/run; LSP servers launch with their own argv (as before, in every
// sandbox mode — the seam is where confining them will go).
import type { EditStrategy, Kernel, LspLauncher, Plugin, PtyLauncher, ShellExecutor } from "@agileforge/kernel";
import { namedRegistry } from "@agileforge/kernel";
import { hashlineTool } from "./edit/hashline.ts";
import { editTool } from "./edit/replace.ts";

export const shellPlugin: Plugin<"shell"> = {
  name: "shell",
  provides: "shell",
  inject: ["sandbox"],
  apply: (ctx): ShellExecutor => {
    const sb = ctx.get("sandbox");
    return { sandboxKind: sb.kind, spawn: (c, o) => sb.spawn(c, o), run: (c, o) => sb.run(c, o) };
  },
};

export const ptyPlugin: Plugin<"pty"> = {
  name: "pty",
  provides: "pty",
  inject: ["sandbox"],
  apply: (ctx): PtyLauncher => {
    const sb = ctx.get("sandbox");
    return { sandboxKind: sb.kind, start: (c, o) => sb.spawn(c, o) };
  },
};

export const lspPlugin: Plugin<"lsp"> = {
  name: "lsp",
  provides: "lsp",
  inject: ["sandbox"],
  apply: (ctx): LspLauncher => ({ sandboxKind: ctx.get("sandbox").kind, argv: (c, a) => [c, ...a] }),
};

export const editPlugin: Plugin<"edit"> = {
  name: "edit-strategies",
  provides: "edit",
  apply: () => {
    const r = namedRegistry<EditStrategy>();
    r.register("hashline", { name: "hashline", tool: hashlineTool });
    r.register("replace", { name: "replace", tool: editTool });
    return r;
  },
};

/** Register the tool-side providers on a kernel (they pend until a sandbox is provided). */
export function registerToolPlugins(k: Kernel): void {
  for (const p of [shellPlugin, ptyPlugin, lspPlugin, editPlugin] as Plugin[]) k.plugin(p);
}
