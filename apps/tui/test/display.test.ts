// P12-10: display flags, ASCII glyphs/borders, reduced-motion spinner, NO_COLOR theme, 30 fps frame batching.
import { expect, test } from "bun:test";
import {
  ASCII_BORDER,
  borderProps,
  frameBatcher,
  glyph,
  nextTheme,
  parseDisplayFlags,
  spinner,
  themeFor,
} from "../src/theme/display.ts";

test("flags and env: theme, ascii, reduced motion (10 fps), NO_COLOR", () => {
  expect(parseDisplayFlags([], {})).toEqual({
    theme: "dark",
    ascii: false,
    reducedMotion: false,
    noColor: false,
    fps: 30,
  });
  const o = parseDisplayFlags(["--theme", "light", "--ascii", "--reduced-motion"], {});
  expect(o).toMatchObject({ theme: "light", ascii: true, reducedMotion: true, fps: 10 });
  expect(parseDisplayFlags(["--theme=high-contrast"], {}).theme).toBe("high-contrast");
  expect(parseDisplayFlags([], { NO_COLOR: "1", AGILEFORGE_THEME: "light" })).toMatchObject({
    noColor: true,
    theme: "light",
  });
  expect(parseDisplayFlags([], { NO_COLOR: "" }).noColor).toBe(false);
});

test("ASCII mode swaps glyphs and borders; reduced motion makes the spinner static", () => {
  const ascii = parseDisplayFlags(["--ascii"], {});
  const uni = parseDisplayFlags([], {});
  expect(["ok", "running", "pending", "blocked"].map((g) => glyph(g as "ok", ascii))).toEqual([
    "[x]",
    "[~]",
    "[ ]",
    "[!]",
  ]);
  expect(glyph("ok", uni)).toBe("✓");
  expect(borderProps(ascii)).toEqual({ borderStyle: "single", customBorderChars: ASCII_BORDER });
  expect(borderProps(uni)).toEqual({ borderStyle: "rounded" });
  expect(Object.values(ASCII_BORDER).every((c) => "+-|".includes(c))).toBe(true);
  expect(spinner(3, parseDisplayFlags(["--reduced-motion"], {}))).toBe("…");
  expect(spinner(1, ascii)).toBe("/");
});

test("themes: named, cycling, NO_COLOR collapses every colour token", () => {
  expect(themeFor(parseDisplayFlags(["--theme", "light"], {})).name).toBe("light");
  expect(themeFor(parseDisplayFlags(["--theme", "bogus"], {})).name).toBe("dark");
  const nc = themeFor(parseDisplayFlags([], { NO_COLOR: "1" }));
  const { name: _n, bg: _b, panel: _p, selection: _s, ...colours } = nc;
  expect(new Set(Object.values(colours)).size).toBe(1);
  expect(nextTheme("dark")).toBe("light");
  expect(nextTheme("high-contrast")).toBe("dark");
});

test("frame batcher: many pushes inside one frame → one flush; next frame starts a new batch", () => {
  const timers: Array<() => void> = [];
  const flushes: number[][] = [];
  const b = frameBatcher<number>((xs) => flushes.push(xs), 30, {
    set: (f) => timers.push(f),
    clear: () => {},
  });
  for (let i = 0; i < 500; i++) b.push(i);
  expect(timers).toHaveLength(1);
  timers[0]!();
  expect(flushes.map((f) => f.length)).toEqual([500]);
  b.push(1);
  expect(timers).toHaveLength(2);
  b.drain();
  expect(flushes.map((f) => f.length)).toEqual([500, 1]);
  expect(b.pending()).toBe(0);
});
