// A tiny stdio language server for tests (Content-Length framing, real process). Behaviour:
// - diagnostics: one error per line containing "BAD" (message "bad token"), published on open/change;
// - definition/references: every occurrence of the word under the cursor across open documents;
// - rename: replaces that word in every open document; willRenameFiles: rewrites `./<old>` import specifiers;
// - it also asks the client `workspace/configuration` during initialize (checks request routing).
// biome-ignore lint/suspicious/noExplicitAny: test fixture parses free-form LSP params
type Params = any;
const docs = new Map<string, string>();
const bucket = (o: Record<string, unknown[]>, k: string) => {
  if (!o[k]) o[k] = [];
  return o[k];
};
let buf: Buffer = Buffer.alloc(0);
let nextId = 1000;

function send(msg: unknown) {
  const body = JSON.stringify(msg);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

function wordAt(text: string, line: number, ch: number): string {
  const l = text.split("\n")[line] ?? "";
  let s = ch;
  let e = ch;
  while (s > 0 && /\w/.test(l[s - 1]!)) s--;
  while (e < l.length && /\w/.test(l[e]!)) e++;
  return l.slice(s, e);
}

function occurrences(word: string) {
  const out: {
    uri: string;
    range: { start: { line: number; character: number }; end: { line: number; character: number } };
  }[] = [];
  for (const [uri, text] of docs)
    text.split("\n").forEach((l, line) => {
      for (const m of l.matchAll(new RegExp(`\\b${word}\\b`, "g")))
        out.push({
          uri,
          range: { start: { line, character: m.index! }, end: { line, character: m.index! + word.length } },
        });
    });
  return out;
}

function publish(uri: string) {
  const diagnostics = (docs.get(uri) ?? "").split("\n").flatMap((l, line) =>
    l.includes("BAD")
      ? [
          {
            range: { start: { line, character: l.indexOf("BAD") }, end: { line, character: l.indexOf("BAD") + 3 } },
            severity: 1,
            source: "fake",
            message: "bad token",
          },
        ]
      : [],
  );
  send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics } });
}

function handle(m: { id?: number; method?: string; params?: Params; result?: unknown }) {
  if (!m.method) return; // a response to our configuration pull
  switch (m.method) {
    case "initialize":
      send({
        jsonrpc: "2.0",
        id: nextId++,
        method: "workspace/configuration",
        params: { items: [{ section: "fake" }] },
      });
      return send({
        jsonrpc: "2.0",
        id: m.id,
        result: { capabilities: { renameProvider: true, definitionProvider: true } },
      });
    case "textDocument/didOpen":
      docs.set(m.params.textDocument.uri, m.params.textDocument.text);
      return publish(m.params.textDocument.uri);
    case "textDocument/didChange":
      docs.set(m.params.textDocument.uri, m.params.contentChanges[0].text);
      return publish(m.params.textDocument.uri);
    case "textDocument/definition":
    case "textDocument/references": {
      const { uri } = m.params.textDocument;
      const w = wordAt(docs.get(uri) ?? "", m.params.position.line, m.params.position.character);
      const all = occurrences(w);
      return send({ jsonrpc: "2.0", id: m.id, result: m.method.endsWith("definition") ? all.slice(0, 1) : all });
    }
    case "textDocument/rename": {
      const { uri } = m.params.textDocument;
      const w = wordAt(docs.get(uri) ?? "", m.params.position.line, m.params.position.character);
      const changes: Record<string, unknown[]> = {};
      for (const o of occurrences(w)) bucket(changes, o.uri).push({ range: o.range, newText: m.params.newName });
      return send({ jsonrpc: "2.0", id: m.id, result: { changes } });
    }
    case "workspace/willRenameFiles": {
      const { oldUri, newUri } = m.params.files[0];
      const base = (u: string) => u.split("/").pop()!.replace(/\.ts$/, "");
      const [from, to] = [base(oldUri), base(newUri)];
      const changes: Record<string, unknown[]> = {};
      for (const [uri, text] of docs)
        text.split("\n").forEach((l, line) => {
          const i = l.indexOf(`./${from}"`);
          if (i >= 0)
            bucket(changes, uri).push({
              range: { start: { line, character: i + 2 }, end: { line, character: i + 2 + from.length } },
              newText: to,
            });
        });
      return send({ jsonrpc: "2.0", id: m.id, result: { changes } });
    }
    case "shutdown":
      return send({ jsonrpc: "2.0", id: m.id, result: null });
    case "exit":
      return process.exit(0);
    default:
      if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `nope ${m.method}` } });
  }
}

process.stdin.on("data", (chunk: Buffer) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const end = buf.indexOf("\r\n\r\n");
    if (end < 0) return;
    const len = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, end).toString())![1]);
    if (buf.length < end + 4 + len) return;
    const body = buf.subarray(end + 4, end + 4 + len).toString();
    buf = buf.subarray(end + 4 + len);
    handle(JSON.parse(body));
  }
});

export {};
