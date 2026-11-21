// Daemon-side A2A client: sends a TeamMessage to a worker and follows the task's stream to its final state.
// Raw JSON-RPC over fetch (method `SendStreamingMessage`, the A2A v1 name) so it can carry the per-worker bearer
// token and an AbortSignal without the SDK's resolver round-trip.
import { newId } from "@agileforge/shared";
import { fromA2AMessage, type TeamMessage, textOfA2A, toWireMessage, type WireMessage } from "./envelope.ts";
import { TaskStates } from "./server.ts";

export interface TaskOutcome {
  taskId: string;
  state: "completed" | "failed" | "input_required" | "canceled" | "unknown";
  text: string;
  data?: Record<string, unknown>;
}

const STATE_NAMES: Record<number, TaskOutcome["state"]> = {
  [TaskStates.COMPLETED]: "completed",
  [TaskStates.FAILED]: "failed",
  [TaskStates.INPUT_REQUIRED]: "input_required",
  [TaskStates.CANCELED]: "canceled",
};

function stateOf(v: unknown): number | undefined {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const k = v.replace(/^TASK_STATE_/, "").toUpperCase() as keyof typeof TaskStates;
    return TaskStates[k];
  }
  return undefined;
}

type StreamChunk = { result?: Record<string, unknown>; error?: { message: string } };

/** Unwraps one JSON-RPC stream result into its payload (task / statusUpdate / artifactUpdate / message). */
function payloadOf(r: Record<string, unknown>): { kind: string; value: Record<string, unknown> } | undefined {
  const p = (r.payload as { $case?: string; value?: Record<string, unknown> } | undefined) ?? undefined;
  if (p?.$case && p.value) return { kind: p.$case, value: p.value };
  for (const k of ["task", "statusUpdate", "artifactUpdate", "message"]) {
    if (r[k]) return { kind: k, value: r[k] as Record<string, unknown> };
  }
  return undefined;
}

export async function sendTask(opts: {
  url: string;
  token?: string;
  message: TeamMessage;
  contextId: string;
  referenceTaskIds?: string[];
  signal?: AbortSignal;
  onProgress?: (text: string, msg: TeamMessage | undefined) => void;
}): Promise<TaskOutcome> {
  const msg = toWireMessage(opts.message, {
    contextId: opts.contextId,
    ...(opts.referenceTaskIds ? { referenceTaskIds: opts.referenceTaskIds } : {}),
  });
  const res = await fetch(opts.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "A2A-Version": "1.0",
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: newId("rpc"),
      method: "SendStreamingMessage",
      params: { message: msg },
    }),
    ...(opts.signal ? { signal: opts.signal } : {}),
    // Agent tasks run for many minutes; only the abort signal may end this stream (Bun's default is 5 min).
    timeout: false,
  } as RequestInit);
  if (!res.ok || !res.body) throw new Error(`A2A ${res.status}: ${await res.text().catch(() => "")}`);
  const out: TaskOutcome = { taskId: "", state: "unknown", text: "" };
  const dec = new TextDecoder();
  let buf = "";
  const handle = (chunk: StreamChunk) => {
    if (chunk.error) {
      out.state = "failed";
      out.text = chunk.error.message;
      return;
    }
    const p = chunk.result ? payloadOf(chunk.result) : undefined;
    if (!p) return;
    const v = p.value;
    if (p.kind === "task") out.taskId = String(v.id ?? out.taskId);
    if (p.kind === "statusUpdate" || p.kind === "task") {
      const status = v.status as { state?: unknown; message?: WireMessage } | undefined;
      const s = stateOf(status?.state);
      const text = textOfA2A(status?.message);
      const team = fromA2AMessage(status?.message);
      if (s !== undefined && STATE_NAMES[s]) {
        out.state = STATE_NAMES[s]!;
        if (text) out.text = text;
        if (team?.data) out.data = team.data;
      } else if (text) opts.onProgress?.(text, team);
    }
    if (p.kind === "artifactUpdate") {
      const art = v.artifact as { parts?: WireMessage["parts"] } | undefined;
      const team = fromA2AMessage(art);
      if (team) {
        out.text = team.body;
        if (team.data) out.data = team.data;
      }
    }
  };
  for await (const c of res.body) {
    buf += dec.decode(c, { stream: true });
    for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = block
        .split("\n")
        .filter((l) => l.startsWith("data: "))
        .map((l) => l.slice(6))
        .join("");
      if (data) handle(JSON.parse(data) as StreamChunk);
    }
  }
  if (buf.trim().startsWith("{")) handle(JSON.parse(buf) as StreamChunk);
  return out;
}

export async function fetchAgentCard(baseUrl: string): Promise<Record<string, unknown>> {
  const u = new URL("/.well-known/agent-card.json", baseUrl);
  const r = await fetch(u, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) throw new Error(`agent card ${r.status}`);
  return (await r.json()) as Record<string, unknown>;
}
