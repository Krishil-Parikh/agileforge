// Agent inspector lines for leases and contracts (design §6.9, plan P10-14). Pure, for tests.
import type { ContractView, LeaseView } from "@agileforge/events";

const mins = (ms: number) => `${Math.max(0, Math.round(ms / 60_000))}m`;

export function leaseLines(agentId: string, leases: LeaseView[], now = Date.now()): string[] {
  return leases
    .filter((l) => l.agentId === agentId)
    .map((l) => `${l.mode === "shared_read" ? "r " : "w "}${l.pattern}  ${l.taskId} · ${mins(l.expiresAt - now)} left`);
}

/** Contracts this agent owns (→ consumers) or consumes (← owner), newest version each. */
export function contractLines(agentId: string, contracts: ContractView[]): string[] {
  const out: string[] = [];
  for (const c of contracts) {
    if (c.ownerAgentId === agentId)
      out.push(`→ ${c.name} v${c.version} ${c.status} · to ${c.consumerAgentIds.join(", ") || "—"}`);
    else if (c.consumerAgentIds.includes(agentId))
      out.push(`← ${c.name} v${c.version} ${c.status} · from ${c.ownerAgentId}`);
  }
  return out;
}

// ---- Agent detail (DESIGN §6.9; plan P12-07) ----

/** Mode changes of one agent, oldest first: [{mode, at, reason}]. */
export function modeHistory(
  events: ReadonlyArray<{ type: string; agentId?: string | null; ts: number; payload: unknown }>,
  agentId: string,
): Array<{ mode: string; at: number; reason?: string }> {
  return events
    .filter((e) => e.type === "agent.mode_changed" && e.agentId === agentId)
    .map((e) => {
      const p = e.payload as { to: string; reason?: string };
      return { mode: p.to, at: e.ts, ...(p.reason ? { reason: p.reason } : {}) };
    });
}

/** Tool calls of the agent still running (no ok / denied yet). */
export function inFlightTools<
  T extends { agentId: string | null; ok?: boolean; denied?: string; tool: string; startedAt: number },
>(tools: Iterable<T>, agentId: string): T[] {
  return [...tools].filter((t) => t.agentId === agentId && t.ok === undefined && !t.denied);
}

/** `12s` / `3m 05s` live timer for a running shell/tool. */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** `k` twice within this window restarts an agent that has a tool call in flight (DESIGN §6.9 confirmation). */
export const KILL_CONFIRM_MS = 3000;
export function killDecision(o: { inFlight: number; lastPressAt: number | null; now: number }): "restart" | "confirm" {
  if (!o.inFlight) return "restart";
  return o.lastPressAt !== null && o.now - o.lastPressAt <= KILL_CONFIRM_MS ? "restart" : "confirm";
}
