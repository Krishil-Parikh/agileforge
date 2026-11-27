// Global keys (design §5.1). Overridable in ~/.agileforge/keys.json. Single-letter keys never fire while a text
// input has focus — the caller enforces that by not dispatching when `inputFocused` is true.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type ScreenId =
  | "launcher"
  | "mission"
  | "agents"
  | "meetings"
  | "board"
  | "documents"
  | "diffs"
  | "git"
  | "qa"
  | "memory"
  | "graph"
  | "timeline"
  | "approvals"
  | "environment"
  | "advisor"
  | "costs"
  | "wizard"
  | "preflight"
  | "ingestion"
  | "roster"
  | "meeting_room"
  | "agent_detail"
  | "palette";

export type Action =
  | { kind: "screen"; screen: ScreenId }
  | { kind: "palette" }
  | { kind: "command_mode" }
  | { kind: "message_mode" }
  | { kind: "toggle_pause" }
  | { kind: "focus_next" }
  | { kind: "focus_prev" }
  | { kind: "up" }
  | { kind: "down" }
  | { kind: "open" }
  | { kind: "back" }
  | { kind: "toggle_events" }
  | { kind: "filter" }
  | { kind: "help" }
  | { kind: "quit" };

export const DEFAULT_KEYS: Record<string, Action> = {
  "1": { kind: "screen", screen: "mission" },
  "2": { kind: "screen", screen: "agents" },
  "3": { kind: "screen", screen: "meetings" },
  "4": { kind: "screen", screen: "board" },
  "5": { kind: "screen", screen: "documents" },
  "6": { kind: "screen", screen: "diffs" },
  "7": { kind: "screen", screen: "git" },
  "8": { kind: "screen", screen: "qa" },
  "9": { kind: "screen", screen: "memory" },
  "0": { kind: "screen", screen: "graph" },
  t: { kind: "screen", screen: "timeline" },
  T: { kind: "screen", screen: "roster" },
  i: { kind: "screen", screen: "ingestion" },
  a: { kind: "screen", screen: "approvals" },
  e: { kind: "screen", screen: "environment" },
  v: { kind: "screen", screen: "advisor" },
  $: { kind: "screen", screen: "costs" },
  "ctrl+p": { kind: "palette" },
  "/": { kind: "command_mode" },
  ":": { kind: "message_mode" },
  space: { kind: "toggle_pause" },
  tab: { kind: "focus_next" },
  "shift+tab": { kind: "focus_prev" },
  up: { kind: "up" },
  k: { kind: "up" },
  down: { kind: "down" },
  j: { kind: "down" },
  return: { kind: "open" },
  enter: { kind: "open" },
  escape: { kind: "back" },
  E: { kind: "toggle_events" },
  f: { kind: "filter" },
  "?": { kind: "help" },
  q: { kind: "quit" },
};

export interface KeyLike {
  name?: string;
  sequence?: string;
  ctrl?: boolean;
  shift?: boolean;
  meta?: boolean;
}

/** Normalises a key event to a binding string: "ctrl+p", "shift+tab", "E", "$", "space". */
export function keyId(k: KeyLike): string {
  const name = k.name ?? k.sequence ?? "";
  if (k.ctrl) return `ctrl+${name.toLowerCase()}`;
  if (name === "tab" && k.shift) return "shift+tab";
  if (name.length === 1) return k.shift && /[a-z]/.test(name) ? name.toUpperCase() : name;
  if (k.sequence && k.sequence.length === 1 && !/[\r\n\t\x1b ]/.test(k.sequence)) return k.sequence;
  return name;
}

export function loadKeymap(
  path = join(process.env.AGILEFORGE_HOME ?? join(homedir(), ".agileforge"), "keys.json"),
): Record<string, Action> {
  if (!existsSync(path)) return DEFAULT_KEYS;
  try {
    const user = JSON.parse(readFileSync(path, "utf8")) as Record<string, Action>;
    return { ...DEFAULT_KEYS, ...user };
  } catch {
    return DEFAULT_KEYS;
  }
}

export function resolveKey(k: KeyLike, map: Record<string, Action>, inputFocused: boolean): Action | undefined {
  const id = keyId(k);
  if (inputFocused)
    return id === "escape" || id === "ctrl+p" || id === "return" || id === "enter" ? map[id] : undefined;
  return map[id];
}
