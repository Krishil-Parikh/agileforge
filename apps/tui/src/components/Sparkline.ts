// Sparkline (plan P12-03): values → block characters, scaled to the max. ASCII mode (`--ascii`) uses _.-:=+#@.
const BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
const ASCII = ["_", ".", "-", ":", "=", "+", "#", "@"];

export function sparkline(values: readonly number[], o: { ascii?: boolean; width?: number } = {}): string {
  const glyphs = o.ascii ? ASCII : BLOCKS;
  let vs = [...values];
  if (o.width && vs.length > o.width) {
    // Downsample by summing adjacent buckets (spend is additive).
    const step = vs.length / o.width;
    vs = Array.from({ length: o.width }, (_, i) =>
      vs.slice(Math.floor(i * step), Math.floor((i + 1) * step)).reduce((a, b) => a + b, 0),
    );
  }
  const max = Math.max(0, ...vs);
  if (max <= 0) return glyphs[0]!.repeat(vs.length);
  return vs.map((v) => glyphs[Math.min(glyphs.length - 1, Math.round((v / max) * (glyphs.length - 1)))]!).join("");
}

/** `[█████░░░░░] 50%` budget bar. */
export function bar(used: number, cap: number, width = 12, ascii = false): string {
  const pct = cap > 0 ? Math.min(1, used / cap) : 0;
  const n = Math.round(pct * width);
  return `[${(ascii ? "#" : "█").repeat(n)}${(ascii ? "." : "░").repeat(width - n)}] ${Math.round(pct * 100)}%`;
}
