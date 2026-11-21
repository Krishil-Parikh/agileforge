// Plain-text tables and status glyphs for CLI output (design §4.3: never colour alone).
const useColor = !process.env.NO_COLOR && process.stdout.isTTY;
const c = (code: number) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
export const green = c(32);
export const yellow = c(33);
export const red = c(31);
export const dim = c(2);
export const bold = c(1);

export function statusGlyph(status: string): string {
  switch (status) {
    case "ok":
      return green("✓ ok");
    case "optional":
      return dim("○ optional");
    case "degraded":
      return yellow("◐ degraded");
    case "outdated":
      return yellow("⚠ outdated");
    default:
      return red("✕ missing");
  }
}

const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

export function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) => Math.max(visible(h).length, ...rows.map((r) => visible(r[i] ?? "").length)));
  const line = (cells: string[]) =>
    cells.map((cell, i) => cell + " ".repeat(Math.max(0, widths[i]! - visible(cell).length))).join("  ");
  return [bold(line(headers)), dim(widths.map((w) => "─".repeat(w)).join("  ")), ...rows.map(line)].join("\n");
}
