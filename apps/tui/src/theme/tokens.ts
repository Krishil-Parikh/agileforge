// Palette tokens (design §4.1). Components use tokens, never hex literals.
export interface Theme {
  name: string;
  bg: string;
  panel: string;
  fg: string;
  muted: string;
  border: string;
  accent: string;
  ok: string;
  warn: string;
  danger: string;
  info: string;
  special: string;
  selection: string;
}

export const DARK: Theme = {
  name: "dark",
  bg: "#1a1b26",
  panel: "#1f2335",
  fg: "#c0caf5",
  muted: "#565f89",
  border: "#3b4261",
  accent: "#7aa2f7",
  ok: "#9ece6a",
  warn: "#e0af68",
  danger: "#f7768e",
  info: "#7dcfff",
  special: "#bb9af7",
  selection: "#283457",
};

export const LIGHT: Theme = {
  name: "light",
  bg: "#e1e2e7",
  panel: "#d5d6db",
  fg: "#3760bf",
  muted: "#848cb5",
  border: "#a8aecb",
  accent: "#2e7de9",
  ok: "#587539",
  warn: "#8c6c3e",
  danger: "#f52a65",
  info: "#007197",
  special: "#9854f1",
  selection: "#b7c1e3",
};

export const HIGH_CONTRAST: Theme = {
  name: "high-contrast",
  bg: "#000000",
  panel: "#000000",
  fg: "#ffffff",
  muted: "#bfbfbf",
  border: "#ffffff",
  accent: "#00ffff",
  ok: "#00ff00",
  warn: "#ffff00",
  danger: "#ff5555",
  info: "#00ffff",
  special: "#ff00ff",
  selection: "#333399",
};

export const THEMES: Record<string, Theme> = { dark: DARK, light: LIGHT, "high-contrast": HIGH_CONTRAST };

export function pickTheme(name = process.env.AGILEFORGE_THEME ?? "dark"): Theme {
  return THEMES[name] ?? DARK;
}

/** NO_COLOR mode: every token collapses to the terminal default; meaning comes from glyphs + words (design §12). */
export const noColor = () => !!process.env.NO_COLOR;
