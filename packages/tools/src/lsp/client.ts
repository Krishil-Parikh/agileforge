// Adapted from can1357/oh-my-pi@2843591798:packages/coding-agent/src/lsp/client.ts — the stdio client core:
// CLIENT_CAPABILITIES, the message router (startMessageReader), server-request answers (handleServerRequest),
// sendRequest/sendNotification with timeout + $/cancelRequest, the initialize → initialized →
// didChangeConfiguration handshake (getOrCreateClient), ensureFileOpen and full-text syncContent. Kept: the
// routing order (method first, so server request ids never collide with ours), publishDiagnostics recording,
// the headless answers. Left out (AgileForge does not use them): the shared-LSP daemon tunnel, lspmux, idle
// reaping, watched-file forwarding, workspace-folder juggling, rust-analyzer/clangd specifics and pull
// diagnostics. `ptree.spawn` → Bun.spawn; logger → silent.
import type { LspLauncher } from "@agileforge/kernel";
import { applyWorkspaceEdit } from "./edits.ts";
import { encodeMessageFrame, MessageFramer } from "./framing.ts";
import { detectLanguageId } from "./lang.ts";
import type { Diagnostic, PublishDiagnosticsParams, WorkspaceEdit } from "./protocol.ts";
import { EquivalentUriMap, fileToUri, readTextFromDisk } from "./uri.ts";

export class LspResponseError extends Error {
  constructor(
    readonly code: number | undefined,
    readonly data: unknown,
    message: string,
  ) {
    super(`LSP error${code === undefined ? "" : ` ${code}`}: ${message}`);
    this.name = "LspResponseError";
  }
}

/** A request the server did not answer within its timeout; it may still be computing the answer. */
export class LspRequestTimeoutError extends Error {
  constructor(
    readonly method: string,
    readonly timeoutMs: number,
  ) {
    super(`LSP request ${method} timed out after ${timeoutMs}ms`);
    this.name = "LspRequestTimeoutError";
  }
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 30000;

/** Copied from upstream, trimmed to the requests we send (fileOperations kept for lsp_move_file). */
export const CLIENT_CAPABILITIES = {
  textDocument: {
    synchronization: { didSave: true, dynamicRegistration: false, willSave: false, willSaveWaitUntil: false },
    hover: { contentFormat: ["markdown", "plaintext"], dynamicRegistration: false },
    definition: { dynamicRegistration: false, linkSupport: true },
    typeDefinition: { dynamicRegistration: false, linkSupport: true },
    implementation: { dynamicRegistration: false, linkSupport: true },
    references: { dynamicRegistration: false },
    rename: { dynamicRegistration: false, prepareSupport: true },
    publishDiagnostics: {
      relatedInformation: true,
      versionSupport: true,
      tagSupport: { valueSet: [1, 2] },
      codeDescriptionSupport: true,
      dataSupport: true,
    },
  },
  window: { workDoneProgress: true },
  workspace: {
    applyEdit: true,
    workspaceEdit: {
      documentChanges: true,
      resourceOperations: ["create", "rename", "delete"],
      failureHandling: "abort",
    },
    configuration: true,
    workspaceFolders: true,
    fileOperations: {
      dynamicRegistration: false,
      willCreate: false,
      didCreate: false,
      willRename: true,
      didRename: true,
      willDelete: false,
      didDelete: false,
    },
  },
};

export interface ServerConfig {
  name: string;
  command: string;
  args?: string[];
  fileTypes: string[];
  rootMarkers?: string[];
  initOptions?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  languageId?: string;
}

type JsonRpcId = number | string;
interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  method: string;
}

export interface LspClient {
  name: string;
  cwd: string;
  config: ServerConfig;
  proc: ReturnType<typeof Bun.spawn>;
  requestId: number;
  pendingRequests: Map<JsonRpcId, Pending>;
  diagnostics: EquivalentUriMap<{ diagnostics: Diagnostic[]; version: number | null }>;
  /** Bumped on every publishDiagnostics; waiters poll it. */
  diagnosticsVersion: number;
  /** Per-document publish counter, so a waiter can tell a fresh answer from a stale one. */
  publishSeq: EquivalentUriMap<number>;
  openFiles: Map<string, { version: number; text: string }>;
  serverCapabilities?: Record<string, unknown>;
  status: "connecting" | "ready" | "error";
  writeQueue: Promise<void>;
  closed: boolean;
}

function write(client: LspClient, message: unknown): Promise<void> {
  // One frame at a time, in order (upstream queueWriteMessage).
  const next = client.writeQueue.then(async () => {
    if (client.closed) throw new Error(`LSP ${client.config.name} is closed`);
    const sink = client.proc.stdin as import("bun").FileSink;
    sink.write(encodeMessageFrame(message));
    await sink.flush();
  });
  client.writeQueue = next.catch(() => {});
  return next;
}

async function sendResponse(
  client: LspClient,
  id: JsonRpcId,
  result: unknown,
  error?: { code: number; message: string },
) {
  await write(client, { jsonrpc: "2.0", id, ...(error ? { error } : { result }) }).catch(() => {});
}

/** Headless answers to server-initiated requests (upstream table, same results). */
async function handleServerRequest(client: LspClient, m: { id: JsonRpcId; method: string; params?: unknown }) {
  switch (m.method) {
    case "workspace/configuration": {
      const items = ((m.params as { items?: Array<{ section?: string }> })?.items ?? []).map((it) => {
        if (!it.section) return client.config.settings ?? {};
        let v: unknown = client.config.settings ?? {};
        for (const k of it.section.split(".")) v = (v as Record<string, unknown> | undefined)?.[k];
        return v ?? null;
      });
      return sendResponse(client, m.id, items);
    }
    case "workspace/workspaceFolders":
      return sendResponse(client, m.id, [{ uri: fileToUri(client.cwd), name: client.cwd.split(/[\\/]/).pop() }]);
    case "workspace/applyEdit": {
      const edit = (m.params as { edit: WorkspaceEdit }).edit;
      try {
        await applyWorkspaceEdit(edit, client.cwd);
        return sendResponse(client, m.id, { applied: true });
      } catch (e) {
        return sendResponse(client, m.id, { applied: false, failureReason: String(e) });
      }
    }
    case "window/showDocument":
      return sendResponse(client, m.id, { success: false });
    case "window/workDoneProgress/create":
    case "client/registerCapability":
    case "client/unregisterCapability":
    case "window/showMessageRequest":
      return sendResponse(client, m.id, null);
    default:
      if (m.method.startsWith("workspace/") && m.method.endsWith("/refresh")) return sendResponse(client, m.id, null);
      return sendResponse(client, m.id, null, { code: -32601, message: `Method not found: ${m.method}` });
  }
}

async function startMessageReader(client: LspClient): Promise<void> {
  const reader = (client.proc.stdout as ReadableStream<Uint8Array>).getReader();
  const framer = new MessageFramer(Buffer.alloc(0));
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      framer.push(value);
      for (const text of framer.drain(() => {})) {
        try {
          const message = JSON.parse(text) as {
            id?: JsonRpcId;
            method?: string;
            params?: unknown;
            result?: unknown;
            error?: { code?: number; message: string; data?: unknown };
          };
          // A message with `method` is server-originated: route it FIRST (upstream #3001: server request ids
          // live in their own id space and collide with ours).
          if (message.method) {
            if (message.id !== undefined) await handleServerRequest(client, message as never);
            else if (message.method === "textDocument/publishDiagnostics" && message.params) {
              const p = message.params as PublishDiagnosticsParams;
              client.diagnostics.set(p.uri, { diagnostics: p.diagnostics, version: p.version ?? null });
              client.publishSeq.set(p.uri, (client.publishSeq.get(p.uri) ?? 0) + 1);
              client.diagnosticsVersion += 1;
            }
          } else if (message.id !== undefined) {
            const pending = client.pendingRequests.get(message.id);
            if (!pending) continue;
            client.pendingRequests.delete(message.id);
            if (message.error)
              pending.reject(
                new LspResponseError(
                  typeof message.error.code === "number" ? message.error.code : undefined,
                  message.error.data,
                  message.error.message,
                ),
              );
            else pending.resolve(message.result);
          }
        } catch {
          // A malformed message must not kill the reader; later frames are still well-formed.
        }
      }
    }
  } catch (err) {
    for (const p of client.pendingRequests.values()) p.reject(new Error(`LSP connection closed: ${err}`));
    client.pendingRequests.clear();
  } finally {
    reader.releaseLock();
  }
}

export async function sendNotification(client: LspClient, method: string, params: unknown): Promise<void> {
  await write(client, { jsonrpc: "2.0", method, params });
}

export function sendRequest(
  client: LspClient,
  method: string,
  params: unknown,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<unknown> {
  const id = ++client.requestId;
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("aborted"));
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => signal?.removeEventListener("abort", onAbort);
  const onAbort = () => {
    client.pendingRequests.delete(id);
    void sendNotification(client, "$/cancelRequest", { id }).catch(() => {});
    if (timeout) clearTimeout(timeout);
    cleanup();
    reject(signal?.reason instanceof Error ? signal.reason : new Error("aborted"));
  };
  const effective = timeoutMs ?? (signal ? undefined : DEFAULT_REQUEST_TIMEOUT_MS);
  if (effective !== undefined)
    timeout = setTimeout(() => {
      if (!client.pendingRequests.has(id)) return;
      client.pendingRequests.delete(id);
      void sendNotification(client, "$/cancelRequest", { id }).catch(() => {});
      cleanup();
      reject(new LspRequestTimeoutError(method, effective));
    }, effective);
  signal?.addEventListener("abort", onAbort, { once: true });
  client.pendingRequests.set(id, {
    method,
    resolve: (r) => {
      if (timeout) clearTimeout(timeout);
      cleanup();
      resolve(r);
    },
    reject: (e) => {
      if (timeout) clearTimeout(timeout);
      cleanup();
      reject(e);
    },
  });
  write(client, { jsonrpc: "2.0", id, method, params }).catch((e: Error) => {
    if (timeout) clearTimeout(timeout);
    client.pendingRequests.delete(id);
    cleanup();
    reject(e);
  });
  return promise;
}

/** Spawn + initialize handshake (upstream getOrCreateClient, without the shared/mux transports). */
/** The kernel's LSP launcher (P12-15); null = launch the server's own argv (unchanged behaviour). */
let launcher: LspLauncher | null = null;
export function setLspLauncher(l: LspLauncher | null): void {
  launcher = l;
}

export async function startClient(config: ServerConfig, cwd: string, initTimeoutMs = 15_000): Promise<LspClient> {
  const argv = launcher ? launcher.argv(config.command, config.args ?? []) : [config.command, ...(config.args ?? [])];
  const proc = Bun.spawn(argv, {
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const client: LspClient = {
    name: `${config.name}@${cwd}`,
    cwd,
    config,
    proc,
    requestId: 0,
    pendingRequests: new Map(),
    diagnostics: new EquivalentUriMap(),
    diagnosticsVersion: 0,
    publishSeq: new EquivalentUriMap(),
    openFiles: new Map(),
    status: "connecting",
    writeQueue: Promise.resolve(),
    closed: false,
  };
  void proc.exited.then((code) => {
    client.closed = true;
    client.status = "error";
    const err = new Error(`LSP server exited unexpectedly (code ${code})`);
    for (const p of client.pendingRequests.values()) p.reject(err);
    client.pendingRequests.clear();
  });
  void startMessageReader(client);
  try {
    const init = (await sendRequest(
      client,
      "initialize",
      {
        processId: process.pid,
        rootUri: fileToUri(cwd),
        rootPath: cwd,
        capabilities: CLIENT_CAPABILITIES,
        initializationOptions: config.initOptions ?? {},
        workspaceFolders: [{ uri: fileToUri(cwd), name: cwd.split(/[\\/]/).pop() }],
      },
      undefined,
      initTimeoutMs,
    )) as { capabilities?: Record<string, unknown> } | null;
    if (!init) throw new Error("Failed to initialize LSP: no response");
    client.serverCapabilities = init.capabilities ?? {};
    await sendNotification(client, "initialized", {});
    await sendNotification(client, "workspace/didChangeConfiguration", { settings: config.settings ?? {} });
    client.status = "ready";
    return client;
  } catch (e) {
    client.status = "error";
    proc.kill();
    throw e;
  }
}

/**
 * didOpen the document once; later calls send a full-text didChange when the text differs (upstream syncContent).
 * `text` overrides the disk content (used to ask for the diagnostics of the committed version in place).
 * Returns the document's publish counter before the change, for {@link waitForDiagnostics}.
 */
export async function syncFile(client: LspClient, filePath: string, text?: string): Promise<number> {
  const uri = fileToUri(filePath);
  const content = text ?? (await readTextFromDisk(filePath));
  const before = client.publishSeq.get(uri) ?? 0;
  const open = client.openFiles.get(uri);
  if (!open) {
    await sendNotification(client, "textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: client.config.languageId ?? detectLanguageId(filePath),
        version: 1,
        text: content,
      },
    });
    client.openFiles.set(uri, { version: 1, text: content });
    return before;
  }
  if (open.text === content) return before - 1; // nothing sent: the current answer is already fresh
  open.version += 1;
  open.text = content;
  await sendNotification(client, "textDocument/didChange", {
    textDocument: { uri, version: open.version },
    contentChanges: [{ text: content }],
  });
  return before;
}

/** Waits for a publish newer than `since` for the document, then 300 ms of quiet; returns its diagnostics. */
export async function waitForDiagnostics(
  client: LspClient,
  filePath: string,
  since: number,
  timeoutMs = 10_000,
): Promise<Diagnostic[]> {
  const uri = fileToUri(filePath);
  const start = Date.now();
  let seen = client.publishSeq.get(uri) ?? 0;
  let quietSince = Date.now();
  while (Date.now() - start < timeoutMs && !client.closed) {
    const now = client.publishSeq.get(uri) ?? 0;
    if (now !== seen) {
      seen = now;
      quietSince = Date.now();
    }
    if (seen > since && Date.now() - quietSince > 300) break;
    await Bun.sleep(25);
  }
  return client.diagnostics.get(uri)?.diagnostics ?? [];
}

export async function shutdownClient(client: LspClient): Promise<void> {
  if (client.closed) return;
  await sendRequest(client, "shutdown", null, undefined, 3000).catch(() => {});
  await sendNotification(client, "exit", null).catch(() => {});
  const exited = await Promise.race([client.proc.exited.then(() => true), Bun.sleep(2000).then(() => false)]);
  if (!exited) client.proc.kill();
  client.closed = true;
}
