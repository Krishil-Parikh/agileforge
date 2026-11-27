// Display options (DESIGN §12; plan P12-10): theme, --ascii, --reduced-motion, NO_COLOR, and the 30 fps frame batcher.
// Set once at startup from argv + env; components read glyphs/borders/spinner through here, never hard-coded.
import type { BorderCharacters } from "@opentui/core";
import { DARK, THEMES, type Theme } from "./tokens.ts";

export interface DisplayOptions {
  theme: string;
  ascii: boolean;
  reducedMotion: boolean;
  noColor: boolean;
  fps: number;
}

export function parseDisplayFlags(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): DisplayOptions {
  const flag = (f: string) => argv.includes(f);
  const val = (f: string) => {
    const i = argv.findIndex((a) => a === f || a.startsWith(`${f}=`));
    if (i < 0) return undefined;
    return argv[i]!.includes("=") ? argv[i]!.split("=")[1] : argv[i + 1];
  };
  const reducedMotion = flag("--reduced-motion") || env.AGILEFORGE_REDUCED_MOTION === "1";
  return {
    theme: val("--theme") ?? env.AGILEFORGE_THEME ?? "dark",
    ascii: flag("--ascii") || env.AGILEFORGE_ASCII === "1",
    reducedMotion,
    noColor: flag("--no-color") || (env.NO_COLOR !== undefined && env.NO_COLOR !== ""),
    // 30 fps cap always; reduced motion drops to 10 so streaming text lands in chunks.
    fps: reducedMotion ? 10 : 30,
  };
}

let current: DisplayOptions = parseDisplayFlags([], {});
export const display = (): DisplayOptions => current;
export function setDisplay(o: DisplayOptions): void {
  current = o;
}

const GLYPHS = {
  ok: ["✓", "[x]"],
  fail: ["✕", "[!]"],
  running: ["◐", "[~]"],
  pending: ["○", "[ ]"],
  blocked: ["⊘", "[!]"],
  flag: ["⚑", "!"],
  arrow: ["→", "->"],
  dot: ["●", "*"],
  bullet: ["▸", ">"],
  follow: ["⤷", ">>"],
  sep: ["│", "|"],
} as const;
export type GlyphName = keyof typeof GLYPHS;
export const glyph = (n: GlyphName, o: DisplayOptions = current): string => GLYPHS[n][o.ascii ? 1 : 0];

export const ASCII_BORDER: BorderCharacters = {
  topLeft: "+",
  topRight: "+",
  bottomLeft: "+",
  bottomRight: "+",
  horizontal: "-",
  vertical: "|",
  topT: "+",
  bottomT: "+",
  leftT: "+",
  rightT: "+",
  cross: "+",
};
/** Box border props: rounded Unicode, or `+-|` in ASCII mode. */
export const borderProps = (o: DisplayOptions = current) =>
  o.ascii ? { borderStyle: "single" as const, customBorderChars: ASCII_BORDER } : { borderStyle: "rounded" as const };

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPIN_ASCII = ["|", "/", "-", "\\"];
/** Spinner frame; static `…` under reduced motion. */
export function spinner(frame: number, o: DisplayOptions = current): string {
  if (o.reducedMotion) return "…";
  const f = o.ascii ? SPIN_ASCII : SPIN;
  return f[Math.abs(frame) % f.length]!;
}

/** NO_COLOR: every token collapses to one foreground on the default background; meaning stays in glyphs + words. */
export const NO_COLOR_THEME: Theme = {
  name: "no-color",
  bg: "#000000",
  panel: "#000000",
  fg: "#ffffff",
  muted: "#ffffff",
  border: "#ffffff",
  accent: "#ffffff",
  ok: "#ffffff",
  warn: "#ffffff",
  danger: "#ffffff",
  info: "#ffffff",
  special: "#ffffff",
  selection: "#444444",
};

export function themeFor(o: DisplayOptions = current): Theme {
  return o.noColor ? NO_COLOR_THEME : (THEMES[o.theme] ?? DARK);
}
export const THEME_NAMES = Object.keys(THEMES);
export const nextTheme = (name: string): string => THEME_NAMES[(THEME_NAMES.indexOf(name) + 1) % THEME_NAMES.length]!;

/**
 * Batches high-rate inputs (event stream, token deltas) into one flush per frame so a busy team never re-renders
 * faster than the fps cap. `push` queues; `flush` runs at most every 1000/fps ms; `drain` flushes synchronously.
 */
export function frameBatcher<T>(
  onFlush: (items: T[]) => void,
  fps: number,
  timers: { set: (f: () => void, ms: number) => unknown; clear: (h: unknown) => void } = {
    set: (f, ms) => setTimeout(f, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  },
) {
  let queue: T[] = [];
  let handle: unknown = null;
  const drain = () => {
    if (handle !== null) timers.clear(handle);
    handle = null;
    if (!queue.length) return;
    const items = queue;
    queue = [];
    onFlush(items);
  };
  return {
    push(item: T) {
      queue.push(item);
      if (handle === null) handle = timers.set(drain, Math.max(1, Math.floor(1000 / fps)));
    },
    drain,
    pending: () => queue.length,
  };
}
