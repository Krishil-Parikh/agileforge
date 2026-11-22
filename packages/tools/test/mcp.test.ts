import { expect, test } from "bun:test";
import { join } from "node:path";
import { invoke, McpConnection } from "../src/index.ts";

test("stdio MCP server tools are exposed as namespaced AgileForge tools", async () => {
  const c = await McpConnection.connect({
    name: "echo",
    command: process.execPath,
    args: [join(import.meta.dir, "fixtures", "echo-mcp.ts")],
  });
  try {
    const tools = await c.tools();
    expect(tools.map((t) => t.name)).toEqual(["echo__echo"]);
    const r = await invoke(tools[0]!, { text: "hi" }, { cwd: process.cwd() } as never);
    expect(r.content).toBe("echo: hi");
  } finally {
    await c.close();
  }
}, 30_000);
