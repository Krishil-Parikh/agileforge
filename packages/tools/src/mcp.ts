// MCP servers as AgileForge tools (plan P7-03/P7-06). The protocol client is pi's packages/mcp, vendored verbatim
// at vendor/pi/mcp (see vendor/PROVENANCE.md); this file only adapts it to the Tool interface. Used for the
// Graphify MCP server and any project-configured MCP server. Tool names are namespaced `<server>__<tool>`.
import { z } from "zod";
import { defineTool, type Tool } from "./types.ts";

export interface McpServerSpec {
  name: string;
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Only expose these server tools (default: all). */
  allow?: string[];
  timeoutMs?: number;
}

// Loaded with a non-literal specifier (like pi-ai in packages/llm) so tsc checks only this narrow surface, not the
// vendored sources under our stricter compiler settings.
interface PiMcpClient {
  connect(transport: unknown): Promise<unknown>;
  listTools(): Promise<Array<{ name: string; description?: string }>>;
  callTool(name: string, args: Record<string, unknown>, opts: { timeoutMs: number }): Promise<unknown>;
  close(): Promise<void>;
}
interface PiMcp {
  McpClient: new (o: { name: string; version: string }) => PiMcpClient;
  StdioTransport: new (o: Record<string, unknown>) => unknown;
}
const PI_MCP = "@earendil-works/pi-mcp";
let piMcp: Promise<PiMcp> | undefined;
const loadPiMcp = () => {
  piMcp ??= import(PI_MCP) as Promise<PiMcp>;
  return piMcp;
};

interface McpContentPart {
  type: string;
  text?: string;
  [k: string]: unknown;
}

function render(parts: McpContentPart[] | undefined): string {
  return (parts ?? [])
    .map((p) => (p.type === "text" ? (p.text ?? "") : `[${p.type} content omitted]`))
    .join("\n")
    .trim();
}

export class McpConnection {
  private constructor(
    readonly spec: McpServerSpec,
    private readonly client: PiMcpClient,
  ) {}

  static async connect(spec: McpServerSpec): Promise<McpConnection> {
    const { McpClient, StdioTransport } = await loadPiMcp();
    const client = new McpClient({ name: "agileforge", version: "1.0.0" });
    const transport = new StdioTransport({
      command: spec.command,
      args: spec.args ?? [],
      ...(spec.cwd ? { cwd: spec.cwd } : {}),
      ...(spec.env ? { env: spec.env } : {}),
      stderr: "pipe",
    });
    await client.connect(transport);
    return new McpConnection(spec, client);
  }

  /** The server's tools, wrapped. Arguments are passed through; the server validates them. */
  async tools(): Promise<Tool[]> {
    const list = await this.client.listTools();
    return list
      .filter((t) => !this.spec.allow || this.spec.allow.includes(t.name))
      .map((t) =>
        defineTool({
          name: `${this.spec.name}__${t.name}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64),
          description: t.description ?? `${t.name} (MCP server ${this.spec.name})`,
          args: z.record(z.unknown()),
          mutates: false,
          run: async (args) => this.call(t.name, args),
        }),
      );
  }

  async call(name: string, args: Record<string, unknown>): Promise<{ content: string; isError?: boolean }> {
    const r = (await this.client.callTool(name, args, { timeoutMs: this.spec.timeoutMs ?? 60_000 })) as {
      content?: McpContentPart[];
      isError?: boolean;
    };
    const content = render(r.content) || "(no content)";
    return r.isError ? { content, isError: true } : { content };
  }

  close(): Promise<void> {
    return this.client.close();
  }
}
