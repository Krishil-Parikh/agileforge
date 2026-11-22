// Minimal stdio MCP server for tests: one tool, `echo`.
const out = (m: unknown) => process.stdout.write(`${JSON.stringify(m)}\n`);
let buf = "";
process.stdin.on("data", (d) => {
  buf += d.toString();
  let i = buf.indexOf("\n");
  while (i >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    i = buf.indexOf("\n");
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    if (m.method === "initialize")
      out({
        jsonrpc: "2.0",
        id: m.id,
        result: {
          protocolVersion: m.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "echo", version: "1" },
        },
      });
    else if (m.method === "tools/list")
      out({
        jsonrpc: "2.0",
        id: m.id,
        result: {
          tools: [
            {
              name: "echo",
              description: "echo text",
              inputSchema: { type: "object", properties: { text: { type: "string" } } },
            },
          ],
        },
      });
    else if (m.method === "tools/call")
      out({
        jsonrpc: "2.0",
        id: m.id,
        result: { content: [{ type: "text", text: `echo: ${m.params.arguments?.text}` }] },
      });
    else out({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no" } });
  }
});
