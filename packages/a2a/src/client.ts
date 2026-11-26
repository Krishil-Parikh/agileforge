// Daemon-side A2A client: sends a TeamMessage to a worker and follows the task's stream to its final state.
// Raw JSON-RPC over fetch with the A2A v1 method names the SDK routes (`SendStreamingMessage`, `SubscribeToTask`)
// so it can carry the per-worker bearer token and an AbortSignal without the SDK's resolver round-trip.
// §18.2 "Reconnect after crash": if the stream drops before a final state, the client re-attaches with
// `SubscribeToTask`, which replays the task's current state (the SDK's DefaultRequestHandler.resubscribe).
import { newId } from "@agileforge/shared";
import { fromA2AMessage, type TeamMessage, textOfA2A, toWireMessage, type WireMessage } from "./envelope.ts";
import { TaskStates } from "./server.ts";

export type TaskState = "completed" | "failed" | "input_required" | "auth_required" | "canceled" | "unknown";

export interface TaskOutcome {
  /** The A2A task id the worker assigned (empty if the worker never answered). */
  taskId: string;
  state: TaskState;
  text: string;
  data?: Record<string, unknown>;
  /** How many times the stream was re-attached with SubscribeToTask. */
  resubscribed?: number;
}

const STATE_NAMES: Record<number, TaskState> = {
  [TaskStates.COMPLETED]: "completed",
  [TaskStates.FAILED]: "failed",
  [TaskStates.INPUT_REQUIRED]: "input_required",
  [TaskStates.AUTH_REQUIRED]: "auth_required",
  [TaskStates.CANCELED]: "canceled",
  [TaskStates.REJECTED]: "failed",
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

interface Endpoint {
  url: string;
  token?: string;
  signal?: AbortSignal;
}

function rpc(o: Endpoint, method: string, params: Record<string, unknown>): Promise<Response> {
  return fetch(o.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "A2A-Version": "1.0",
      ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: newId("rpc"), method, params }),
    ...(o.signal ? { signal: o.signal } : {}),
    // Agent tasks run for many minutes; only the abort signal may end this stream (Bun's default is 5 min).
    timeout: false,
  } as RequestInit);
}

const FINAL = new Set<TaskState>(["completed", "failed", "input_required", "auth_required", "canceled"]);
export const isFinal = (s: TaskState): boolean => FINAL.has(s);

type Progress = (text: string, msg: TeamMessage | undefined) => void;

interface Sinks {
  onTaskId?: (id: string) => void;
  onProgress?: Progress;
  /** When set, JSON-RPC errors go here instead of failing the outcome (the caller decides). */
  onError?: (message: string) => void;
}

function handler(out: TaskOutcome, { onTaskId, onProgress, onError }: Sinks) {
  return (chunk: StreamChunk) => {
    if (chunk.error) {
      if (onError) return onError(chunk.error.message);
      out.state = "failed";
      out.text = chunk.error.message;
      return;
    }
    const p = chunk.result ? payloadOf(chunk.result) : undefined;
    if (!p) return;
    const v = p.value;
    const id = String((p.kind === "task" ? v.id : v.taskId) ?? "");
    if (id && id !== out.taskId) {
      out.taskId = id;
      onTaskId?.(id);
    }
    if (p.kind === "statusUpdate" || p.kind === "task") {
      const status = v.status as { state?: unknown; message?: WireMessage } | undefined;
      const s = stateOf(status?.state);
      const text = textOfA2A(status?.message);
      const team = fromA2AMessage(status?.message);
      if (s !== undefined && STATE_NAMES[s]) {
        out.state = STATE_NAMES[s]!;
        if (text) out.text = text;
        if (team?.data) out.data = team.data;
      } else if (text) onProgress?.(text, team);
    }
    if (p.kind === "artifactUpdate") {
      const team = fromA2AMessage(v.artifact as { parts?: WireMessage["parts"] } | undefined);
      if (team) {
        out.text = team.body;
        if (team.data) out.data = team.data;
      }
    }
  };
}

/**
 * Reads an SSE task stream (or a one-shot JSON-RPC body) into `out`. A broken stream (network error) just ends
 * the read so the caller may re-attach; aborts propagate.
 */
async function follow(res: Response, out: TaskOutcome, sinks: Sinks = {}): Promise<void> {
  const handle = handler(out, sinks);
  if (!res.body) return;
  const dec = new TextDecoder();
  let buf = "";
  try {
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
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return; // dropped mid-stream: the caller may re-attach
  }
  if (buf.trim().startsWith("{")) handle(JSON.parse(buf) as StreamChunk);
}

const call = (o: Endpoint, method: string, params: Record<string, unknown>) =>
  rpc(o, method, params).catch((e: Error) => {
    if (e.name === "AbortError") throw e;
    return null; // worker unreachable right now
  });

/**
 * Re-attach to a task. The SDK refuses SubscribeToTask for a task that already reached a terminal state (and for
 * an unknown one), so on refusal we read the task once with GetTask, which still "replays current task state".
 */
async function reattach(o: Endpoint, out: TaskOutcome, onProgress?: Progress): Promise<void> {
  let refused: string | undefined;
  const res = await call(o, "SubscribeToTask", { id: out.taskId });
  if (!res?.ok) return;
  await follow(res, out, {
    ...(onProgress ? { onProgress } : {}),
    onError: (m) => {
      refused = m;
    },
  });
  if (refused === undefined) return;
  const got = await call(o, "GetTask", { id: out.taskId });
  const body = got?.ok ? ((await got.json().catch(() => null)) as StreamChunk | null) : null;
  if (body?.result) handler(out, {})({ result: { task: body.result } });
  else {
    out.state = "failed";
    out.text = body?.error?.message ?? refused;
  }
}

export interface SendTaskOptions extends Endpoint {
  message: TeamMessage;
  contextId: string;
  /** §18.2 "Revision after completion": earlier A2A task ids this one revises (audit chain). */
  referenceTaskIds?: string[];
  onProgress?: Progress;
  /** Called once the worker has assigned the A2A task id (so the caller can record it). */
  onTaskId?: (id: string) => void;
  /** Re-attach attempts when the stream drops before a final state (default 3). */
  resubscribeAttempts?: number;
}

export async function sendTask(opts: SendTaskOptions): Promise<TaskOutcome> {
  const msg = toWireMessage(opts.message, {
    contextId: opts.contextId,
    ...(opts.referenceTaskIds?.length ? { referenceTaskIds: opts.referenceTaskIds } : {}),
  });
  const res = await rpc(opts, "SendStreamingMessage", { message: msg });
  if (!res.ok || !res.body) throw new Error(`A2A ${res.status}: ${await res.text().catch(() => "")}`);
  const out: TaskOutcome = { taskId: "", state: "unknown", text: "" };
  await follow(res, out, {
    ...(opts.onTaskId ? { onTaskId: opts.onTaskId } : {}),
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
  });
  const attempts = opts.resubscribeAttempts ?? 3;
  let n = 0;
  while (!isFinal(out.state) && out.taskId && n < attempts && !opts.signal?.aborted) {
    n++;
    await reattach(opts, out, opts.onProgress);
  }
  if (n) out.resubscribed = n;
  return out;
}

/**
 * §18.2 SubscribeToTask: re-attach to a worker's task stream (after a daemon reconnect) and follow it to its final
 * state. A finished task replays its final state at once; `unknown` when the worker no longer knows the task.
 */
export async function subscribeTask(opts: Endpoint & { taskId: string; onProgress?: Progress }): Promise<TaskOutcome> {
  const out: TaskOutcome = { taskId: opts.taskId, state: "unknown", text: "" };
  await reattach(opts, out, opts.onProgress);
  return out;
}

export async function fetchAgentCard(baseUrl: string): Promise<Record<string, unknown>> {
  const u = new URL("/.well-known/agent-card.json", baseUrl);
  const r = await fetch(u, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) throw new Error(`agent card ${r.status}`);
  return (await r.json()) as Record<string, unknown>;
}
