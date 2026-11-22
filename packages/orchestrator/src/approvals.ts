// Approval queue (TA §21.4, design §6.18): one place for every human decision. Store-backed; callers can await a
// decision. Only the asking agent waits; blocking kinds also raise a project-level toast in the TUI.
import { type ApprovalKind, type ApprovalPayload, BLOCKING_KINDS } from "@agileforge/policy";
import { ConflictError, NotFoundError, newId } from "@agileforge/shared";
import type { ApprovalRow, ApprovalStatus } from "@agileforge/store";
import type { ProjectRuntime } from "./hub.ts";

export interface Decision {
  status: Exclude<ApprovalStatus, "pending">;
  response: Record<string, unknown> | null;
}

const waiters = new Map<string, Array<(d: Decision) => void>>();

export function requestApproval(
  rt: ProjectRuntime,
  a: { kind: ApprovalKind; title: string; payload: ApprovalPayload; agentId?: string | null; dedupeKey?: string },
): ApprovalRow {
  if (a.dedupeKey) {
    const open = rt.repos.approvals
      .where({ project_id: rt.id, status: "pending", kind: a.kind })
      .find((r) => (JSON.parse(r.payload_json) as { dedupeKey?: string }).dedupeKey === a.dedupeKey);
    if (open) return open;
  }
  const row: ApprovalRow = {
    id: newId("apr"),
    project_id: rt.id,
    agent_id: a.agentId ?? null,
    kind: a.kind,
    title: a.title,
    payload_json: JSON.stringify({ ...a.payload, ...(a.dedupeKey ? { dedupeKey: a.dedupeKey } : {}) }),
    status: "pending",
    response_json: null,
    created_at: Date.now(),
    resolved_at: null,
  };
  rt.tx(() => {
    rt.repos.approvals.insert(row);
    rt.emit({
      type: "approval.requested",
      agentId: row.agent_id,
      payload: { approvalId: row.id, kind: a.kind, title: a.title, blocking: BLOCKING_KINDS.has(a.kind) },
    });
  });
  return row;
}

export function resolveApproval(rt: ProjectRuntime, id: string, d: Decision): ApprovalRow {
  const a = rt.repos.approvals.get(id);
  if (!a) throw new NotFoundError("approval", id);
  if (a.status !== "pending") throw new ConflictError(`approval already ${a.status}`);
  const row = rt.tx(() => {
    const r = rt.repos.approvals.update(id, {
      status: d.status,
      response_json: d.response ? JSON.stringify(d.response) : null,
      resolved_at: Date.now(),
    });
    rt.emit({ type: "approval.resolved", agentId: a.agent_id, payload: { approvalId: id, status: d.status } });
    return r;
  });
  for (const w of waiters.get(id) ?? []) w(d);
  waiters.delete(id);
  return row;
}

/** Resolves when the approval is decided (immediately if it already was). */
export function waitForApproval(rt: ProjectRuntime, id: string, signal?: AbortSignal): Promise<Decision> {
  const a = rt.repos.approvals.require(id);
  if (a.status !== "pending") {
    return Promise.resolve({ status: a.status, response: a.response_json ? JSON.parse(a.response_json) : null });
  }
  return new Promise((resolve) => {
    const list = waiters.get(id) ?? [];
    list.push(resolve);
    waiters.set(id, list);
    signal?.addEventListener("abort", () => resolve({ status: "rejected", response: { reason: "aborted" } }));
  });
}
