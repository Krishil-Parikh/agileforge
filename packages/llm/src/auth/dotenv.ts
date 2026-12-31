// Reads provider keys from a `.env` file: ~/.agileforge/.env, then the one next to this installation. Never from the
// current directory, which can be a project the agents write to. A value may hold several keys separated by commas.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { agileforgeHome } from "../models/catalog.user.ts";

const INSTALL_ROOT = join(import.meta.dir, "..", "..", "..", "..");

/** Names are upper-cased, so `openrouter_api_key = a, b` and `OPENROUTER_API_KEY=a,b` mean the same. */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const raw = m[2]!.trim();
    const quoted = /^(["'])([^"']*)\1\s*(?:#.*)?$/.exec(raw);
    out[m[1]!.toUpperCase()] = quoted ? quoted[2]! : raw.replace(/(^|\s)#.*$/, "").trim();
  }
  return out;
}

export function envFilePaths(home = agileforgeHome()): string[] {
  return [join(home, ".env"), join(INSTALL_ROOT, ".env")];
}

export function readDotEnv(paths = envFilePaths()): Record<string, string> {
  // Earlier files win.
  return Object.assign(
    {},
    ...paths
      .filter((p) => existsSync(p))
      .reverse()
      .map((p) => parseDotEnv(readFileSync(p, "utf8"))),
  );
}

/** `key_1, "key_2", key_1` → [key_1, key_2]. */
export function splitKeys(value: string | undefined): string[] {
  return [
    ...new Set(
      (value ?? "")
        .split(/[,\s]+/)
        .map((k) => k.replace(/^["']|["']$/g, ""))
        .filter(Boolean),
    ),
  ];
}
