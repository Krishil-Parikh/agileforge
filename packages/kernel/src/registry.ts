// Adapted from deepseek-ai/deepseek-harness@2e39e70496:.agents/notes/implemented/architecture/2026-06-13-capability-seams.md
// (cordis services + `inject`: "a provider registers ctx.shell; a consumer declares inject: ['shell'] and its fiber
// pends until the service exists") — change: a small synchronous registry instead of the cordis runtime. Semantics
// kept: a plugin applies once every injected key is present; it is disposed and re-applied whenever a key it injects
// is re-provided, so swapping the sandbox moves shell, PTY and LSP with it; removing a provider pends its dependants.
// TA §8.10 (copy order step 9).
import type { Capabilities, CapabilityKey, NamedRegistry } from "./capabilities.ts";

export interface KernelContext {
  get<K extends CapabilityKey>(key: K): Capabilities[K];
}

export interface Plugin<K extends CapabilityKey = CapabilityKey> {
  name: string;
  /** The Service Definition this plugin provides (omit for pure Consumers). */
  provides?: K;
  /** Keys that must exist before `apply` runs; a change to any of them re-applies this plugin. */
  inject?: readonly CapabilityKey[];
  apply(ctx: KernelContext): Capabilities[K] | undefined;
  dispose?(impl: unknown): void;
}

interface State {
  plugin: Plugin;
  impl: unknown;
  active: boolean;
  generation: number;
}

export interface InventoryRow {
  name: string;
  provides: CapabilityKey | null;
  inject: CapabilityKey[];
  active: boolean;
  generation: number;
}

export class Kernel {
  private readonly plugins: State[] = [];
  private readonly services = new Map<CapabilityKey, { by: string; impl: unknown }>();
  private readonly listeners = new Set<(key: CapabilityKey, by: string | null) => void>();

  /** Register a plugin; it applies now if its injections are satisfied, else pends. Returns an unregister function. */
  plugin<K extends CapabilityKey>(p: Plugin<K>): () => void {
    if (this.plugins.some((s) => s.plugin.name === p.name))
      throw new Error(`kernel: plugin "${p.name}" already registered`);
    const st: State = { plugin: p as unknown as Plugin, impl: undefined, active: false, generation: 0 };
    this.plugins.push(st);
    this.tryApply(st);
    return () => this.remove(p.name);
  }

  /** Replace the provider of a key: unregisters whoever provides it now, then registers `p` (dependants restart). */
  swap<K extends CapabilityKey>(p: Plugin<K>): () => void {
    if (!p.provides) throw new Error(`kernel: swap needs a provider ("${p.name}" provides nothing)`);
    const cur = this.services.get(p.provides);
    if (cur) this.remove(cur.by);
    return this.plugin(p);
  }

  get<K extends CapabilityKey>(key: K): Capabilities[K] {
    const s = this.services.get(key);
    if (!s) throw new Error(`kernel: no provider for "${key}"${this.pendingFor(key)}`);
    return s.impl as Capabilities[K];
  }

  has(key: CapabilityKey): boolean {
    return this.services.has(key);
  }

  providerOf(key: CapabilityKey): string | null {
    return this.services.get(key)?.by ?? null;
  }

  /** Inventory (dsh plugin inventory): every plugin, whether it is applied, what it provides and needs. */
  inventory(): InventoryRow[] {
    return this.plugins.map((s) => ({
      name: s.plugin.name,
      provides: s.plugin.provides ?? null,
      inject: [...(s.plugin.inject ?? [])],
      active: s.active,
      generation: s.generation,
    }));
  }

  onChange(fn: (key: CapabilityKey, by: string | null) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  remove(name: string): void {
    const i = this.plugins.findIndex((s) => s.plugin.name === name);
    if (i < 0) return;
    const st = this.plugins[i]!;
    this.deactivate(st);
    this.plugins.splice(i, 1);
  }

  /** Dispose everything, dependants first. */
  dispose(): void {
    for (const st of [...this.plugins].reverse()) this.deactivate(st);
    this.plugins.length = 0;
  }

  private tryApply(st: State): void {
    if (st.active) return;
    const p = st.plugin;
    if (!(p.inject ?? []).every((k) => this.services.has(k))) return;
    const holder = p.provides ? this.services.get(p.provides) : undefined;
    if (p.provides && holder && holder.by !== p.name)
      throw new Error(`kernel: "${p.name}" provides "${p.provides}", already provided by "${holder.by}" (use swap)`);
    const impl = p.apply({ get: (k) => this.get(k) });
    st.impl = impl;
    st.active = true;
    st.generation++;
    if (!p.provides) return;
    if (impl === undefined)
      throw new Error(`kernel: "${p.name}" declared provides "${p.provides}" but returned nothing`);
    this.services.set(p.provides, { by: p.name, impl });
    this.emit(p.provides, p.name);
    // Anything waiting on (or depending on) this key applies / restarts now.
    for (const dep of this.dependantsOf(p.provides)) {
      if (dep.active) this.deactivate(dep);
      this.tryApply(dep);
    }
  }

  private deactivate(st: State): void {
    if (!st.active) return;
    st.active = false;
    const key = st.plugin.provides;
    if (key && this.services.get(key)?.by === st.plugin.name) {
      // Dependants go first (they hold references into this service).
      for (const dep of this.dependantsOf(key)) this.deactivate(dep);
      this.services.delete(key);
      this.emit(key, null);
    }
    st.plugin.dispose?.(st.impl);
    st.impl = undefined;
  }

  private dependantsOf(key: CapabilityKey): State[] {
    return this.plugins.filter((s) => (s.plugin.inject ?? []).includes(key));
  }

  private pendingFor(key: CapabilityKey): string {
    const p = this.plugins.find((s) => s.plugin.provides === key && !s.active);
    if (!p) return "";
    const missing = (p.plugin.inject ?? []).filter((k) => !this.services.has(k));
    return ` ("${p.plugin.name}" is waiting for ${missing.join(", ")})`;
  }

  private emit(key: CapabilityKey, by: string | null): void {
    for (const l of this.listeners) l(key, by);
  }
}

/** A NamedRegistry backed by a Map (for `edit` and other many-provider keys). */
export function namedRegistry<T>(): NamedRegistry<T> {
  const m = new Map<string, T>();
  return {
    register: (n, impl) => {
      m.set(n, impl);
    },
    get: (n) => m.get(n),
    names: () => [...m.keys()],
  };
}
