// Agent-side A2A server: agent card at /.well-known/agent-card.json, JSON-RPC (with SSE streaming) at /a2a.
// Uses the official SDK's DefaultRequestHandler + JsonRpcTransportHandler, served by Bun.serve on 127.0.0.1 so the
// Express adapter (a peer dependency) is not needed.
import {
  AgentEvent,
  type AgentExecutor,
  DefaultRequestHandler,
  type ExecutionEventBus,
  InMemoryTaskStore,
  JsonRpcTransportHandler,
  type RequestContext,
  ServerCallContext,
  UnauthenticatedUser,
} from "@a2a-js/sdk/server";
import type { TeamMessage } from "./envelope.ts";
import { fromA2AMessage, ROLE_AGENT, textOfA2A, toA2AMessage } from "./envelope.ts";

export const TaskStates = {
  SUBMITTED: 1,
  WORKING: 2,
  COMPLETED: 3,
  FAILED: 4,
  CANCELED: 5,
  INPUT_REQUIRED: 6,
  REJECTED: 7,
  AUTH_REQUIRED: 8,
} as const;

export interface AgentCardInput {
  agentId: string;
  role: string;
  description: string;
  skills: Array<{ id: string; name: string; description: string; tags?: string[] }>;
  url: string;
}

export function agentCard(c: AgentCardInput) {
  return {
    name: c.agentId,
    description: c.description,
    supportedInterfaces: [{ url: c.url, protocolBinding: "JSONRPC", tenant: "", protocolVersion: "1.0" }],
    provider: { organization: "AgileForge", url: "https://localhost" },
    version: "1.0.0",
    capabilities: { streaming: true, pushNotifications: false, extensions: [], extendedAgentCard: false },
    securitySchemes: {},
    securityRequirements: [],
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills: c.skills.map((s) => ({
      ...s,
      tags: s.tags ?? [c.role],
      examples: [],
      inputModes: [],
      outputModes: [],
      securityRequirements: [],
    })),
    signatures: [],
  };
}

/** What a worker does with an inbound task. `progress` publishes intermediate status; the return value is the result. */
export type TeamTaskHandler = (input: {
  message: TeamMessage | undefined;
  text: string;
  taskId: string;
  contextId: string;
  signal: AbortSignal;
  progress: (text: string) => void;
}) => Promise<{
  state: "completed" | "failed" | "input_required" | "auth_required";
  text: string;
  data?: Record<string, unknown>;
}>;

class Executor implements AgentExecutor {
  private running = new Map<string, AbortController>();
  constructor(
    private readonly agentId: string,
    private readonly handle: TeamTaskHandler,
  ) {}

  async execute(ctx: RequestContext, bus: ExecutionEventBus): Promise<void> {
    const { taskId, contextId } = ctx;
    const status = (state: number, text?: string, data?: Record<string, unknown>) => ({
      state,
      message:
        text !== undefined
          ? (toA2AMessage(
              { kind: "status", from: this.agentId, to: "daemon", body: text, ...(data ? { data } : {}) },
              { contextId, taskId, role: ROLE_AGENT },
            ) as never)
          : undefined,
      timestamp: new Date().toISOString(),
    });
    bus.publish(
      AgentEvent.task({
        id: taskId,
        contextId,
        status: status(TaskStates.WORKING),
        artifacts: [],
        history: [ctx.userMessage],
        metadata: undefined,
      } as never),
    );
    const ac = new AbortController();
    this.running.set(taskId, ac);
    try {
      const r = await this.handle({
        message: fromA2AMessage(ctx.userMessage as never),
        text: textOfA2A(ctx.userMessage as never),
        taskId,
        contextId,
        signal: ac.signal,
        progress: (text) =>
          bus.publish(
            AgentEvent.statusUpdate({
              taskId,
              contextId,
              status: status(TaskStates.WORKING, text),
              metadata: undefined,
            } as never),
          ),
      });
      const state =
        r.state === "completed"
          ? TaskStates.COMPLETED
          : r.state === "failed"
            ? TaskStates.FAILED
            : r.state === "auth_required"
              ? TaskStates.AUTH_REQUIRED
              : TaskStates.INPUT_REQUIRED;
      bus.publish(
        AgentEvent.artifactUpdate({
          taskId,
          contextId,
          artifact: {
            artifactId: `${taskId}-result`,
            name: "result",
            description: "",
            parts: toA2AMessage(
              { kind: "status", from: this.agentId, to: "daemon", body: r.text, ...(r.data ? { data: r.data } : {}) },
              { contextId },
            ).parts,
            metadata: undefined,
            extensions: [],
          },
          append: false,
          lastChunk: true,
          metadata: undefined,
        } as never),
      );
      bus.publish(
        AgentEvent.statusUpdate({
          taskId,
          contextId,
          status: status(state, r.text, r.data),
          metadata: undefined,
        } as never),
      );
    } catch (e) {
      bus.publish(
        AgentEvent.statusUpdate({
          taskId,
          contextId,
          status: status(TaskStates.FAILED, String(e)),
          metadata: undefined,
        } as never),
      );
    } finally {
      this.running.delete(taskId);
      bus.finished();
    }
  }

  async cancelTask(taskId: string, bus: ExecutionEventBus): Promise<void> {
    this.running.get(taskId)?.abort();
    bus.finished();
  }
}

export interface AgentServer {
  url: string;
  port: number;
  stop(): void;
}

export function serveAgent(opts: {
  agentId: string;
  role: string;
  description: string;
  skills?: AgentCardInput["skills"];
  handle: TeamTaskHandler;
  port?: number;
  /** Bearer token required on every request (the daemon's per-worker token). */
  token?: string;
}): AgentServer {
  let card: ReturnType<typeof agentCard> | null = null;
  const executor = new Executor(opts.agentId, opts.handle);
  let rpc: JsonRpcTransportHandler | null = null;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: opts.port ?? 0,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/.well-known/agent-card.json") return Response.json(card);
      if (opts.token && req.headers.get("authorization") !== `Bearer ${opts.token}`)
        return new Response("unauthorized", { status: 401 });
      if (url.pathname !== "/a2a" || req.method !== "POST") return new Response("not found", { status: 404 });
      const body = await req.json();
      const ctx = new ServerCallContext({ user: new UnauthenticatedUser() } as never);
      const result = await rpc!.handle(body as Record<string, unknown>, ctx);
      if (result && typeof (result as AsyncGenerator).next === "function") {
        // Error handling follows the SDK's own Express adapter (a2aproject/a2a-js@1.3.0 src/server/express
        // jsonRpcHandler): a failure before the first event is a plain 200 JSON-RPC error; a failure mid-stream
        // is an `event: error` SSE frame. Without this, SubscribeToTask on a finished/unknown task (which the
        // SDK refuses by throwing) would look like an empty, successful stream.
        const iter = (result as AsyncGenerator<unknown>)[Symbol.asyncIterator]();
        const rpcError = (e: unknown) => ({
          jsonrpc: "2.0",
          id: (body as { id?: unknown }).id ?? null,
          error: JsonRpcTransportHandler.mapToJSONRPCError(e),
        });
        let first: IteratorResult<unknown>;
        try {
          first = await iter.next();
        } catch (e) {
          return Response.json(rpcError(e));
        }
        const enc = new TextEncoder();
        return new Response(
          new ReadableStream({
            async start(c) {
              // Heartbeat comments keep long, quiet task streams alive.
              const hb = setInterval(() => c.enqueue(enc.encode(": hb\n\n")), 15_000);
              try {
                if (!first.done) c.enqueue(enc.encode(`data: ${JSON.stringify(first.value)}\n\n`));
                for (let r = await iter.next(); !r.done; r = await iter.next())
                  c.enqueue(enc.encode(`data: ${JSON.stringify(r.value)}\n\n`));
              } catch (e) {
                c.enqueue(enc.encode(`event: error\ndata: ${JSON.stringify(rpcError(e))}\n\n`));
              } finally {
                clearInterval(hb);
                c.close();
              }
            },
          }),
          { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
        );
      }
      return Response.json(result);
    },
  });
  const url = `http://127.0.0.1:${server.port}/a2a`;
  card = agentCard({
    agentId: opts.agentId,
    role: opts.role,
    description: opts.description,
    skills: opts.skills ?? [{ id: opts.role, name: opts.role, description: opts.description }],
    url,
  });
  rpc = new JsonRpcTransportHandler(new DefaultRequestHandler(card as never, new InMemoryTaskStore(), executor));
  return { url, port: server.port!, stop: () => server.stop(true) };
}
