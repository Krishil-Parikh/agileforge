// Daemon composition through the kernel registry (P12-15, TA §8.10 step 9). llm and memory may not import kernel
// (TA §6.3), so their Service Definitions are added here by declaration merging and provided by daemon plugins:
//   llm.providers — the provider registry (Ollama + Gemini, or the scripted fake under AGILEFORGE_FAKE_SCRIPT)
//   graph         — the code-graph engine the memory API queries
// Swapping either (kernel.swap) changes what the daemon uses without touching its consumers.
import { Kernel } from "@agileforge/kernel";
import { createKeyStore, defaultRegistry, type KeyStore, loadCatalog, type ProviderRegistry } from "@agileforge/llm";
import { CodeGraph } from "@agileforge/memory";

export interface GraphEngine {
  readonly name: string;
  load(path: string): CodeGraph | null;
}

declare module "@agileforge/kernel" {
  interface Capabilities {
    "llm.providers": ProviderRegistry;
    "llm.keys": KeyStore;
    "llm.catalog": ReturnType<typeof loadCatalog>;
    graph: GraphEngine;
  }
}

export function composeDaemonKernel(o: { providers?: () => ProviderRegistry } = {}): Kernel {
  const k = new Kernel();
  k.plugin({ name: "llm-keys", provides: "llm.keys", apply: () => createKeyStore() });
  k.plugin({ name: "model-catalog", provides: "llm.catalog", apply: () => loadCatalog() });
  k.plugin({
    name: o.providers ? "llm-providers-override" : "llm-providers",
    provides: "llm.providers",
    inject: ["llm.catalog", "llm.keys"],
    apply: (ctx) => o.providers?.() ?? defaultRegistry(ctx.get("llm.catalog"), ctx.get("llm.keys")),
  });
  k.plugin({
    name: "graph-graphify",
    provides: "graph",
    apply: () => ({ name: "graphify", load: (p) => CodeGraph.load(p) }),
  });
  return k;
}

let shared: Kernel | null = null;
/** The daemon process's kernel (composed on first use). */
export function daemonKernel(): Kernel {
  shared ??= composeDaemonKernel();
  return shared;
}
