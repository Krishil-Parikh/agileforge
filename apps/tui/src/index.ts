// @agileforge/tui front door. Loads the Solid JSX transform for OpenTUI before importing any .tsx module,
// so the TUI works no matter which directory `agileforge` is launched from.
import type { TuiOptions } from "./types.ts";

export type { TuiOptions };

export async function runTui(opts: TuiOptions): Promise<void> {
  await import("@opentui/solid/preload" as string);
  const { startApp } = (await import("./main.tsx")) as { startApp: (o: TuiOptions) => Promise<void> };
  await startApp(opts);
}

export { type ClientState, emptyState, fromSnapshot, reduce, reduceAll } from "./store/project-store.ts";
export const PACKAGE_NAME = "@agileforge/tui";
