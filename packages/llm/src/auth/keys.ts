// API key loading (adapted from the idea in vendor/opencode/packages/core/src/credential.ts: credentials stay local,
// are resolved per integration, and are never logged). Order: .env → env → ~/.agileforge/keys.json (must be 0600).
// The .env file wins because it is what the user edits: a running process may still carry the value it started with.
// Keys only ever live in the daemon; workers use proxy mode and never see them (TA §22.3).
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agileforgeHome } from "../models/catalog.user.ts";
import { readDotEnv, splitKeys } from "./dotenv.ts";

const ENV_NAMES: Record<string, string[]> = {
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
  hms: ["HMS_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
};

/** Every environment variable that can hold a provider key, blanked: what a worker process gets. */
export const NO_KEYS_ENV: Record<string, string> = Object.fromEntries(
  Object.values(ENV_NAMES)
    .flat()
    .map((n) => [n, ""]),
);

export interface KeyStore {
  get(provider: string): string | undefined;
  /** Every key of a provider that can take several (comma separated), in order. */
  all(provider: string): string[];
  /** Names of providers that have a key (never the values). */
  present(): string[];
  /** All secret values, for the redactor. */
  secrets(): string[];
}

export function keysPath(home = agileforgeHome()): string {
  return join(home, "keys.json");
}

function readKeyFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  if (process.platform !== "win32") {
    const mode = statSync(path).mode & 0o777;
    if (mode & 0o077) throw new Error(`${path} must be mode 0600 (is ${mode.toString(8)})`);
  }
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
}

export function createKeyStore(opts: { env?: Record<string, string | undefined>; path?: string } = {}): KeyStore {
  const env: Record<string, string | undefined> = opts.env ?? { ...process.env, ...readDotEnv() };
  const file = readKeyFile(opts.path ?? keysPath());
  const get = (provider: string): string | undefined => {
    for (const n of ENV_NAMES[provider] ?? [`${provider.toUpperCase()}_API_KEY`]) {
      const v = env[n];
      if (v) return v;
    }
    return file[provider] || undefined;
  };
  const all = (provider: string) => splitKeys(get(provider));
  return {
    get,
    all,
    present: () => [...new Set([...Object.keys(ENV_NAMES), ...Object.keys(file)])].filter((p) => !!get(p)),
    secrets: () =>
      [...new Set([...Object.keys(ENV_NAMES), ...Object.keys(file)].flatMap((p) => [get(p) ?? "", ...all(p)]))].filter(
        Boolean,
      ),
  };
}

export function saveKey(provider: string, value: string, path = keysPath()): void {
  const existing = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, string>) : {};
  existing[provider] = value;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(existing, null, 2), { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(path, 0o600);
}
