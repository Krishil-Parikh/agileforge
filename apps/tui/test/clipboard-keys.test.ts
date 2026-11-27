// P12-11: OSC 52 copy (plain + tmux passthrough, size cap) and keys.json overrides (bind, unbind, shorthand, warnings).
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_KEYS, loadKeymap, mergeKeymap } from "../src/keys/keymap.ts";
import { copyToClipboard, OSC52_MAX, osc52 } from "../src/util/clipboard.ts";

test("osc52: base64 payload, BEL-terminated; tmux wraps in DCS passthrough; capped", () => {
  expect(osc52("T-014", {})).toBe(`\x1b]52;c;${Buffer.from("T-014").toString("base64")}\x07`);
  const tm = osc52("x", { TMUX: "/tmp/tmux" });
  expect(tm.startsWith("\x1bPtmux;\x1b\x1b]52;c;")).toBe(true);
  expect(tm.endsWith("\x1b\\")).toBe(true);
  const big = osc52("a".repeat(200_000), {});
  expect(big.length).toBeLessThanOrEqual(OSC52_MAX + 10);
  let w = "";
  copyToClipboard("abc", (s) => {
    w = s;
  });
  expect(w).toContain(Buffer.from("abc").toString("base64"));
});

test("keys.json: bind, unbind with null, screen shorthand, invalid entries warned and skipped", () => {
  const { keys, warnings } = mergeKeymap(
    { g: "graph", q: null, x: { kind: "copy" }, z: { kind: "launch_missiles" }, w: "nowhere" },
    ["graph", "mission"],
  );
  expect(keys.g).toEqual({ kind: "screen", screen: "graph" });
  expect(keys.q).toBeUndefined();
  expect(keys.x).toEqual({ kind: "copy" });
  expect(keys.z).toBeUndefined();
  expect(keys.y).toEqual({ kind: "copy" }); // default copy binding kept
  expect(warnings).toHaveLength(2);
  const dir = mkdtempSync(join(tmpdir(), "af-keys-"));
  writeFileSync(join(dir, "bad.json"), "{not json");
  const msgs: string[] = [];
  expect(loadKeymap(join(dir, "bad.json"), [], (m) => msgs.push(m))).toBe(DEFAULT_KEYS);
  expect(msgs[0]).toContain("keys.json ignored");
});
