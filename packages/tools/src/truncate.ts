// Output caps (limits from pi, vendor/pi/packages/coding-agent/src/core/tools/truncate.ts): keep the model's
// context small; the full text is spilled to a file the agent can read back.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newId } from "@agileforge/shared";

export const MAX_LINES = 2000;
export const MAX_BYTES = 50 * 1024;

export function capTail(text: string, maxLines = 200, maxBytes = 16 * 1024): { text: string; truncated: boolean } {
  let lines = text.split("\n");
  let truncated = false;
  if (lines.length > maxLines) {
    lines = lines.slice(-maxLines);
    truncated = true;
  }
  let out = lines.join("\n");
  if (out.length > maxBytes) {
    out = out.slice(-maxBytes);
    truncated = true;
  }
  return { text: out, truncated };
}

export function spill(dir: string, text: string, prefix = "out"): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, `${newId(prefix)}.log`);
  writeFileSync(p, text);
  return p;
}
