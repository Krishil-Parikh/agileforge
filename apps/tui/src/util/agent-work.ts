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
