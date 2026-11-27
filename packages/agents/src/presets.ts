// Presets: named plugin bundles for the worker kernel (P12-16; vendor-map "Presets (plugin bundles) → Adapt").
// Shape adapted from deepseek-ai/deepseek-harness@2e39e70496:packages/preset/agent-preset-registry/src/definition.ts
// (PresetDefinition { id, name, description, order, plugins: rows }) and its `entryListProblem` row validation —
// change: rows are { name, disabled?, config? } naming kernel plugins (no cordis loader, groups or JsExpr), and a
// preset must enable the `sandbox` and `shell` rows, which every agent needs.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Kernel, Plugin } from "@agileforge/kernel";
import { parse as parseYaml } from "yaml";

export interface PresetRow {
  readonly name: string;
  readonly disabled?: boolean;
  readonly config?: Record<string, unknown>;
}

export interface PresetDefinition {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly order?: number;
  readonly plugins: readonly PresetRow[];
}

export const REQUIRED_ROWS = ["sandbox", "shell"] as const;

/** Why a row list is not a valid composition (upstream entryListProblem, flattened: no groups). */
export function entryListProblem(rows: unknown): string | undefined {
  if (!Array.isArray(rows)) return "the composition must be a top-level list of plugin rows";
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const label = `row ${String(index + 1)}`;
    if (typeof row !== "object" || row === null || Array.isArray(row))
      return `${label} is not a plugin row (expected a map with a "name")`;
    const { name, disabled } = row as { name?: unknown; disabled?: unknown };
    if (typeof name !== "string" || name === "") return `${label} names no plugin (a "name" string is required)`;
    if (disabled !== undefined && typeof disabled !== "boolean") return `${label} "disabled" must be true or false`;
    if (seen.has(name)) return `${label} repeats plugin "${name}"`;
    seen.add(name);
  }
  for (const r of REQUIRED_ROWS)
    if (!(rows as PresetRow[]).some((x) => x.name === r && !x.disabled)) return `the "${r}" plugin must be enabled`;
  return undefined;
}

export function parsePreset(text: string, path = "<inline>"): PresetDefinition {
  const raw = parseYaml(text) as Partial<PresetDefinition> | null;
  if (!raw || typeof raw.id !== "string" || !raw.id) throw new Error(`${path}: preset needs an "id"`);
  const problem = entryListProblem(raw.plugins);
  if (problem) throw new Error(`${path}: ${problem}`);
  return raw as PresetDefinition;
}

/** Every `*.yaml` preset in the directories; later directories override earlier ones (project > user > built-in). */
export function loadPresets(dirs: string[]): Map<string, PresetDefinition> {
  const out = new Map<string, PresetDefinition>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)
      .filter((x) => x.endsWith(".yaml"))
      .sort()) {
      const p = parsePreset(readFileSync(join(dir, f), "utf8"), join(dir, f));
      out.set(p.id, p);
    }
  }
  return new Map([...out.entries()].sort((a, b) => (a[1].order ?? 99) - (b[1].order ?? 99)));
}

/** Register a preset's enabled rows on a kernel from a name → plugin table; unknown names are an error. */
export function applyPreset(k: Kernel, preset: PresetDefinition, plugins: Record<string, Plugin>): string[] {
  const enabled = preset.plugins.filter((r) => !r.disabled);
  const unknown = enabled.filter((r) => !plugins[r.name]).map((r) => r.name);
  if (unknown.length) throw new Error(`preset "${preset.id}": no plugin named ${unknown.join(", ")}`);
  for (const r of enabled) k.plugin(plugins[r.name]!);
  return enabled.map((r) => r.name);
}
