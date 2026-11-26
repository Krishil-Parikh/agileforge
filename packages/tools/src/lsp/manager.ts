// Which language server serves a file, one client per (server, root), and the "zero new diagnostics" check
// (plan P10-12; TA §8.3). Server definitions are oh-my-pi's defaults.json, copied unchanged (./servers.json);
// a server is used only when its command is on PATH. No server → `no_lsp:<lang>` degraded answer, never a crash.
// `diagnosticIdentity` is copied from oh-my-pi@2843591798:packages/coding-agent/src/lsp/diagnostics-ledger.ts.
import { existsSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import {
  type LspClient,
  type ServerConfig,
  shutdownClient,
  startClient,
  syncFile,
  waitForDiagnostics,
} from "./client.ts";
import { detectLanguageId } from "./lang.ts";
import type { Diagnostic } from "./protocol.ts";
import DEFAULTS from "./servers.json" with { type: "json" };
import { formatDiagnostic } from "./uri.ts";

const DIAGNOSTIC_LOCATION_PREFIX_RE = /^.*?:\d+:\d+\s+/;
export function diagnosticIdentity(message: string): string {
  return message.replace(DIAGNOSTIC_LOCATION_PREFIX_RE, "");
}

type RawServer = Omit<ServerConfig, "name"> & { disabled?: boolean };

/** Upstream table → ServerConfig list, in upstream priority order. */
export function defaultServers(): ServerConfig[] {
  return Object.entries(DEFAULTS as Record<string, RawServer>)
    .filter(([, s]) => s && !s.disabled && Array.isArray(s.fileTypes) && s.command)
    .map(([name, s]) => ({ ...s, name }));
}

export type Resolved = { ok: true; client: LspClient } | { ok: false; degraded: string };

export class LspManager {
  private clients = new Map<string, Promise<LspClient>>();
  constructor(
    readonly root: string,
    private readonly servers: ServerConfig[] = defaultServers(),
    private readonly which: (cmd: string) => string | null = (c) => Bun.which(c),
  ) {}

  /** First configured server for the file type whose command exists. */
  serverFor(filePath: string): ServerConfig | null {
    const ext = extname(filePath).toLowerCase();
    return this.servers.find((s) => s.fileTypes.includes(ext) && this.which(s.command)) ?? null;
  }

  /** Nearest ancestor (inside the workspace) holding one of the server's root markers; else the workspace. */
  private rootFor(s: ServerConfig, filePath: string): string {
    const top = resolve(this.root);
    for (let d = dirname(resolve(filePath)); d.startsWith(top); d = dirname(d)) {
      if ((s.rootMarkers ?? []).some((m) => existsSync(join(d, m)))) return d;
      if (d === top) break;
    }
    return top;
  }

  async clientFor(filePath: string): Promise<Resolved> {
    const s = this.serverFor(filePath);
    if (!s) return { ok: false, degraded: `no_lsp:${detectLanguageId(filePath)}` };
    const root = this.rootFor(s, filePath);
    const key = `${s.name}@${root}`;
    let p = this.clients.get(key);
    if (!p) {
      p = startClient({ ...s, command: this.which(s.command) ?? s.command }, root);
      this.clients.set(key, p);
      p.catch(() => this.clients.delete(key));
    }
    try {
      const c = await p;
      if (c.closed) {
        this.clients.delete(key);
        return this.clientFor(filePath);
      }
      return { ok: true, client: c };
    } catch (e) {
      return {
        ok: false,
        degraded: `no_lsp:${detectLanguageId(filePath)} (${s.name} failed: ${String(e).slice(0, 200)})`,
      };
    }
  }

  async diagnostics(filePath: string): Promise<{ degraded?: string; diagnostics: Diagnostic[] }> {
    const r = await this.clientFor(filePath);
    if (!r.ok) return { degraded: r.degraded, diagnostics: [] };
    const since = await syncFile(r.client, filePath);
    return { diagnostics: await waitForDiagnostics(r.client, filePath, since) };
  }

  /**
   * Error diagnostics in the current file that the committed version (`baseText`; null = new file) did not
   * have. The base text is shown to the server in place of the file, then the disk text again — nothing is
   * written, and the project context stays the same.
   */
  async newErrors(filePath: string, baseText: string | null): Promise<{ degraded?: string; errors: string[] }> {
    const r = await this.clientFor(filePath);
    if (!r.ok) return { degraded: r.degraded, errors: [] };
    const errorsOf = (ds: Diagnostic[]) =>
      ds.filter((d) => (d.severity ?? 1) === 1).map((d) => formatDiagnostic(d, filePath));
    // Counted by identity (upstream ledger key, location stripped so moved lines are not "new"): an error is new
    // when its identity occurs more often now than in the base version — a second copy of an old error counts.
    const baseline = new Map<string, number>();
    if (baseText !== null) {
      const s0 = await syncFile(r.client, filePath, baseText);
      for (const m of errorsOf(await waitForDiagnostics(r.client, filePath, s0))) {
        const k = diagnosticIdentity(m);
        baseline.set(k, (baseline.get(k) ?? 0) + 1);
      }
    }
    const s1 = await syncFile(r.client, filePath);
    const now = errorsOf(await waitForDiagnostics(r.client, filePath, s1));
    const errors: string[] = [];
    for (const m of now) {
      const k = diagnosticIdentity(m);
      const left = baseline.get(k) ?? 0;
      if (left > 0) baseline.set(k, left - 1);
      else errors.push(m);
    }
    return { errors };
  }

  async shutdown(): Promise<void> {
    const all = [...this.clients.values()];
    this.clients.clear();
    await Promise.allSettled(all.map(async (p) => shutdownClient(await p)));
  }
}

const managers = new Map<string, LspManager>();
/** One manager per workspace root (an agent's worktree). */
export function lspFor(root: string): LspManager {
  const k = resolve(root);
  let m = managers.get(k);
  if (!m) {
    m = new LspManager(k);
    managers.set(k, m);
  }
  return m;
}
/** Test hook / custom server tables. */
export function setLspManager(root: string, m: LspManager | null): void {
  if (m) managers.set(resolve(root), m);
  else managers.delete(resolve(root));
}
