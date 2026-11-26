// Agent-facing LSP tools (plan P10-12; TA §8.3): diagnostics, definition, references, symbol rename and file move
// with import rewriting. Built on the adapted oh-my-pi client; the move follows upstream lsp/tool.ts's rules:
// edits come from `workspace/willRenameFiles`, are applied before the move (applyEditsThenRename rolls them back
// if the move fails), a server that supports the request but fails it aborts with no mutation (upstream #8380),
// and a server without the request moves the file with an explicit "imports NOT rewritten" note.
// Positions are 1-based for the model; LSP positions are 0-based.
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { defineTool, type ToolContext, type ToolResult } from "../types.ts";
import { LspResponseError, sendNotification, sendRequest, syncFile } from "./client.ts";
import { applyEditsThenRename, applyWorkspaceEdit, flattenWorkspaceTextEdits } from "./edits.ts";
import { lspFor } from "./manager.ts";
import type { Location, LocationLink, WorkspaceEdit } from "./protocol.ts";
import { fileToUri, formatDiagnostic, formatLocation, sortDiagnostics, uriToFile } from "./uri.ts";

const abs = (ctx: ToolContext, p: string) => (isAbsolute(p) ? resolve(p) : resolve(ctx.root, p));
const degraded = (d: string): ToolResult => ({
  content: `${d}: no language server for this file; use grep/read instead.`,
  details: { degraded: d },
});
const Pos = z.object({
  path: z.string(),
  line: z.number().int().min(1).describe("1-based line"),
  column: z.number().int().min(1).describe("1-based column of the symbol"),
});

function locations(r: unknown): Location[] {
  const arr = Array.isArray(r) ? r : r ? [r] : [];
  return arr.map((x: Location | LocationLink) =>
    "targetUri" in x ? { uri: x.targetUri, range: x.targetSelectionRange ?? x.targetRange } : x,
  );
}

async function at(ctx: ToolContext, a: z.infer<typeof Pos>, method: string, extra: Record<string, unknown> = {}) {
  const file = abs(ctx, a.path);
  const r = await lspFor(ctx.root).clientFor(file);
  if (!r.ok) return { degraded: r.degraded } as const;
  await syncFile(r.client, file);
  const result = await sendRequest(
    r.client,
    method,
    { textDocument: { uri: fileToUri(file) }, position: { line: a.line - 1, character: a.column - 1 }, ...extra },
    ctx.signal,
  );
  return { client: r.client, file, result } as const;
}

/** Every file a workspace edit touches must pass the write gate (leases, task scope) before anything is written. */
function gate(ctx: ToolContext, edit: WorkspaceEdit): string | undefined {
  const files = new Set([...flattenWorkspaceTextEdits(edit).keys()].map(uriToFile));
  for (const c of edit.documentChanges ?? []) {
    if ("kind" in c && c.kind === "rename") {
      files.add(uriToFile(c.oldUri));
      files.add(uriToFile(c.newUri));
    } else if ("kind" in c) files.add(uriToFile(c.uri));
  }
  for (const f of files) {
    const why = ctx.checkWrite?.(f);
    if (why) return `${f}: ${why}`;
  }
  return undefined;
}

export const lspDiagnosticsTool = defineTool({
  name: "lsp_diagnostics",
  description: "Language-server diagnostics (type errors, lint) for a file in your workspace.",
  args: z.object({ path: z.string() }),
  mutates: false,
  async run(a, ctx) {
    const file = abs(ctx, a.path);
    const r = await lspFor(ctx.root).diagnostics(file);
    if (r.degraded) return degraded(r.degraded);
    const lines = sortDiagnostics(r.diagnostics).map((d) => formatDiagnostic(d, a.path));
    return { content: lines.length ? lines.join("\n") : `${a.path}: no diagnostics`, details: { count: lines.length } };
  },
});

export const lspDefinitionTool = defineTool({
  name: "lsp_definition",
  description: "Where the symbol at path:line:column is defined.",
  args: Pos,
  mutates: false,
  async run(a, ctx) {
    const r = await at(ctx, a, "textDocument/definition");
    if ("degraded" in r) return degraded(r.degraded!);
    const locs = locations(r.result).map((l) => formatLocation(l, ctx.root));
    return { content: locs.length ? locs.join("\n") : "no definition found" };
  },
});

export const lspReferencesTool = defineTool({
  name: "lsp_references",
  description: "Every reference to the symbol at path:line:column (including its declaration).",
  args: Pos,
  mutates: false,
  async run(a, ctx) {
    const r = await at(ctx, a, "textDocument/references", { context: { includeDeclaration: true } });
    if ("degraded" in r) return degraded(r.degraded!);
    const locs = locations(r.result).map((l) => formatLocation(l, ctx.root));
    return { content: locs.length ? `${locs.length} reference(s):\n${locs.join("\n")}` : "no references found" };
  },
});

export const lspRenameTool = defineTool({
  name: "lsp_rename",
  description:
    "Rename the symbol at path:line:column everywhere it is used (imports included), via the language server.",
  args: Pos.extend({ new_name: z.string().min(1) }),
  mutates: true,
  async run(a, ctx) {
    const r = await at(ctx, a, "textDocument/rename", { newName: a.new_name });
    if ("degraded" in r) return degraded(r.degraded!);
    const edit = r.result as WorkspaceEdit | null;
    if (!edit || (!edit.changes && !edit.documentChanges))
      return { content: "the server returned no rename edits", isError: true };
    const denied = gate(ctx, edit);
    if (denied) return { content: `rename refused, no files changed: ${denied}`, isError: true };
    const res = await applyWorkspaceEdit(edit, ctx.root);
    for (const c of res.executed) if (c.kind === "edit") await syncFile(r.client, uriToFile(c.uri)).catch(() => {});
    return { content: res.applied.join("\n") || "no changes", details: { files: res.executed.length } };
  },
});

export const lspMoveFileTool = defineTool({
  name: "lsp_move_file",
  description: "Move/rename a file and let the language server rewrite the imports that point at it.",
  args: z.object({ from: z.string(), to: z.string() }),
  mutates: true,
  async run(a, ctx) {
    const source = abs(ctx, a.from);
    const dest = abs(ctx, a.to);
    for (const f of [source, dest]) {
      const why = ctx.checkWrite?.(f);
      if (why) return { content: `move refused: ${f}: ${why}`, isError: true };
    }
    const files = [{ oldUri: fileToUri(source), newUri: fileToUri(dest) }];
    const r = await lspFor(ctx.root).clientFor(source);
    let edit: WorkspaceEdit | null = null;
    let note = "";
    if (!r.ok) note = `imports NOT rewritten: ${r.degraded}`;
    else {
      try {
        await syncFile(r.client, source);
        edit = (await sendRequest(
          r.client,
          "workspace/willRenameFiles",
          { files },
          ctx.signal,
        )) as WorkspaceEdit | null;
      } catch (e) {
        const notImplemented = e instanceof LspResponseError && e.code === -32601;
        if (!notImplemented)
          return {
            content: `aborted: workspace/willRenameFiles failed (${String(e).slice(0, 300)}), so references would dangle. No files were moved.`,
            isError: true,
          };
        note = `imports NOT rewritten: ${r.client.config.name} does not implement workspace/willRenameFiles`;
      }
    }
    const references = edit
      ? [...flattenWorkspaceTextEdits(edit)].map(([uri, edits]) => ({ filePath: uriToFile(uri), edits }))
      : [];
    if (edit) {
      const denied = gate(ctx, edit);
      if (denied) return { content: `move refused, no files changed: ${denied}`, isError: true };
    }
    await applyEditsThenRename(references, source, dest);
    if (r.ok) await sendNotification(r.client, "workspace/didRenameFiles", { files }).catch(() => {});
    const lines = [
      `moved ${a.from} → ${a.to}`,
      ...references.map((x) => `rewrote ${x.edits.length} import(s) in ${x.filePath}`),
    ];
    if (note) lines.push(note);
    return { content: lines.join("\n"), details: { rewritten: references.length } };
  },
});

export const lspTools = [lspDiagnosticsTool, lspDefinitionTool, lspReferencesTool, lspRenameTool, lspMoveFileTool];
