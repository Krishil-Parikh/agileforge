// TeamMessage envelope carried inside A2A data parts (TA §18.3), plus helpers to build/parse A2A messages.
import { newId } from "@agileforge/shared";
import { z } from "zod";

export const TeamMessageSchema = z.object({
  kind: z.enum([
    "task_assign",
    "meeting_turn",
    "contract_proposal",
    "contract_reply",
    "heads_up",
    "question",
    "answer",
    "status",
  ]),
  from: z.string(),
  to: z.union([z.string(), z.literal("broadcast")]),
  sprintId: z.string().optional(),
  taskId: z.string().optional(),
  body: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
  evidence: z.array(z.object({ kind: z.enum(["file", "graph_node", "doc", "test"]), ref: z.string() })).optional(),
});
export type TeamMessage = z.infer<typeof TeamMessageSchema>;

/** Wire shape of an A2A v1 message (as the SDK serialises it). */
export interface WireMessage {
  messageId: string;
  contextId: string;
  taskId: string;
  role: number | string;
  parts: Array<{
    content?: { $case: "text" | "data"; value: unknown };
    text?: string;
    data?: unknown;
    metadata?: unknown;
    filename?: string;
    mediaType?: string;
  }>;
  metadata?: Record<string, unknown>;
  extensions: string[];
  referenceTaskIds: string[];
}

export const ROLE_USER = 1;
export const ROLE_AGENT = 2;

/** Proto-JSON wire form (what JSON-RPC clients send): oneof fields are top-level keys, enums are names. */
export function toWireMessage(
  m: TeamMessage,
  opts: { contextId: string; taskId?: string; referenceTaskIds?: string[] },
): Record<string, unknown> {
  return {
    messageId: newId("msg"),
    contextId: opts.contextId,
    ...(opts.taskId ? { taskId: opts.taskId } : {}),
    role: "ROLE_USER",
    parts: [
      { text: m.body, mediaType: "text/plain" },
      { data: m, mediaType: "application/json" },
    ],
    metadata: { agileforge: true },
    ...(opts.referenceTaskIds?.length ? { referenceTaskIds: opts.referenceTaskIds } : {}),
  };
}

/** SDK-internal form (what an AgentExecutor publishes on its event bus). */
export function toA2AMessage(
  m: TeamMessage,
  opts: { contextId: string; taskId?: string; role?: number; referenceTaskIds?: string[] },
): WireMessage {
  return {
    messageId: newId("msg"),
    contextId: opts.contextId,
    taskId: opts.taskId ?? "",
    role: opts.role ?? ROLE_USER,
    parts: [
      { content: { $case: "text", value: m.body }, metadata: undefined, filename: "", mediaType: "text/plain" },
      { content: { $case: "data", value: m }, metadata: undefined, filename: "", mediaType: "application/json" },
    ],
    metadata: { agileforge: true },
    extensions: [],
    referenceTaskIds: opts.referenceTaskIds ?? [],
  };
}

/** Extracts the TeamMessage from an A2A message (data part), falling back to its text. */
export function fromA2AMessage(msg: { parts?: WireMessage["parts"] } | undefined): TeamMessage | undefined {
  for (const p of msg?.parts ?? []) {
    const value = p.content?.$case === "data" ? p.content.value : p.data;
    const r = TeamMessageSchema.safeParse(value);
    if (r.success) return r.data;
  }
  return undefined;
}

export function textOfA2A(msg: { parts?: WireMessage["parts"] } | undefined): string {
  return (msg?.parts ?? [])
    .map((p) => (p.content?.$case === "text" ? String(p.content.value) : (p.text ?? "")))
    .join("");
}
