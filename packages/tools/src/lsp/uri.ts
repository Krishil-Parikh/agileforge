// Adapted from can1357/oh-my-pi@2843591798:packages/coding-agent/src/lsp/utils.ts — the URI, disk-read and
// diagnostic-formatting helpers only; imports point at ./support.ts and ./protocol.ts. Logic unchanged; severityToIcon (TUI theme) left out.
import * as fs from "node:fs/promises";
import path from "node:path";
import type { Diagnostic, DiagnosticSeverity, Location } from "./protocol.ts";
import { formatPathRelativeToCwd, specialFileKind } from "./support.ts";

/** Read a file's text, refusing FIFOs, devices and sockets, whose reads can block forever or never end. */
export async function readTextFromDisk(filePath: string): Promise<string> {
  const kind = specialFileKind(await fs.stat(filePath));
  if (kind) throw new Error(`Cannot open '${filePath}': it is a ${kind}, not a regular file or directory.`);
  return Bun.file(filePath).text();
}

// =============================================================================
// URI Handling (Cross-Platform)
// =============================================================================

/**
 * Convert a file path to a file:// URI.
 * Uses the URL machinery so special characters (`%`, `#`, `?`, spaces) are
 * percent-encoded; plain concatenation produced URIs that broke round-trips.
 * Handles Windows drive letters correctly.
 */
export function fileToUri(filePath: string): string {
  return Bun.pathToFileURL(path.resolve(filePath)).href;
}

/**
 * Convert a file:// URI to a file path.
 * Tolerates both percent-encoded URIs and lax servers that send raw paths.
 * Handles Windows drive letters correctly.
 */
export function uriToFile(uri: string): string {
  if (!uri.startsWith("file://")) {
    return uri;
  }

  // A raw `#`/`?` parses *successfully* as fragment/query and silently
  // truncates the path — it never reaches the catch below. LSP servers do
  // not use fragments or queries on file URIs (encoded forms are %23/%3F),
  // so raw occurrences mean a lax server sent an unencoded path.
  if (uri.includes("#") || uri.includes("?")) {
    return laxUriToFile(uri);
  }

  try {
    return Bun.fileURLToPath(uri);
  } catch {
    // Not a well-formed file URL (unencoded characters, stray `%`, host
    // component). Fall back to a lenient manual conversion.
    return laxUriToFile(uri);
  }
}

function laxUriToFile(uri: string): string {
  let filePath = uri.slice(7);
  try {
    filePath = decodeURIComponent(filePath);
  } catch {
    // Invalid percent-encoding — treat as a literal path.
  }

  // Windows: file:///C:/path → C:/path (strip leading slash before drive letter)
  if (process.platform === "win32" && filePath.startsWith("/") && /^[A-Za-z]:/.test(filePath.slice(1))) {
    filePath = filePath.slice(1);
  }

  return filePath;
}

/** Map that treats equivalent file URI spellings as the same key. */
export class EquivalentUriMap<Value> extends Map<string, Value> {
  #key(uri: string): string {
    if (!uri.startsWith("file://")) return uri;
    const filePath = path.normalize(uriToFile(uri));
    return process.platform === "win32" ? filePath.toLowerCase() : filePath;
  }

  override delete(uri: string): boolean {
    const key = this.#key(uri);
    return super.delete(key);
  }

  override get(uri: string): Value | undefined {
    const key = this.#key(uri);
    return super.get(key);
  }

  override has(uri: string): boolean {
    const key = this.#key(uri);
    return super.has(key);
  }

  override set(uri: string, value: Value): this {
    const key = this.#key(uri);
    return super.set(key, value);
  }
}

// =============================================================================
// Diagnostic Formatting
const SEVERITY_NAMES: Record<DiagnosticSeverity, string> = {
  1: "error",
  2: "warning",
  3: "info",
  4: "hint",
};

/**
 * Convert diagnostic severity number to string name.
 */
export function severityToString(severity?: DiagnosticSeverity): string {
  return SEVERITY_NAMES[severity ?? 1] ?? "unknown";
}

/**
 * Sort diagnostics by severity, then by location and message.
 */
export function sortDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics.sort((a, b) => {
    const aSeverity = a.severity ?? 1;
    const bSeverity = b.severity ?? 1;
    if (aSeverity !== bSeverity) return aSeverity - bSeverity;
    const aLine = a.range.start.line;
    const bLine = b.range.start.line;
    if (aLine !== bLine) return aLine - bLine;
    const aCol = a.range.start.character;
    const bCol = b.range.start.character;
    if (aCol !== bCol) return aCol - bCol;
    return a.message.localeCompare(b.message);
  });
}

function diagnosticFingerprint(d: Diagnostic): string {
  return `${d.range.start.line}:${d.range.start.character}:${d.range.end.line}:${d.range.end.character}:${d.source ?? ""}:${d.message}`;
}

/**
 * Merge two diagnostic lists, preserving order and deduplicating by range, source and message.
 */
export function mergeDiagnosticLists(primary: Diagnostic[], secondary: Diagnostic[]): Diagnostic[] {
  if (primary.length === 0) return secondary.slice();
  if (secondary.length === 0) return primary.slice();
  const seen = new Set<string>();
  const merged: Diagnostic[] = [];
  for (const d of primary) {
    const key = diagnosticFingerprint(d);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(d);
    }
  }
  for (const d of secondary) {
    const key = diagnosticFingerprint(d);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(d);
    }
  }
  return merged;
}

/**
 * Strip noise from diagnostic messages (clippy URLs, override hints).
 */
function stripDiagnosticNoise(message: string): string {
  return message
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      // Skip "for further information visit <url>" lines
      if (trimmed.startsWith("for further information visit")) return false;
      // Skip bare URLs
      if (/^https?:\/\//.test(trimmed)) return false;
      return true;
    })
    .join("\n")
    .trim();
}

/**
 * Format a diagnostic as a human-readable string.
 */
export function formatDiagnostic(diagnostic: Diagnostic, filePath: string): string {
  const severity = severityToString(diagnostic.severity);
  const line = diagnostic.range.start.line + 1;
  const col = diagnostic.range.start.character + 1;
  const source = diagnostic.source ? `[${diagnostic.source}] ` : "";
  const code = diagnostic.code ? ` (${diagnostic.code})` : "";
  const message = stripDiagnosticNoise(diagnostic.message);

  return `${filePath}:${line}:${col} [${severity}] ${source}${message}${code}`;
}

/**
 * Format a location as file:line:col relative to cwd.
 */
export function formatLocation(location: Location, cwd: string): string {
  const file = formatPathRelativeToCwd(uriToFile(location.uri), cwd);
  const line = location.range.start.line + 1;
  const col = location.range.start.character + 1;
  return `${file}:${line}:${col}`;
}
