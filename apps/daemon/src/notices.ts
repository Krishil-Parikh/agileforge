// System notices → live agent sessions (plan P10-10; TA §16.3, §17.2). The integrator ("integrated moved to
// abc1234 after T-014 merged") and the scheduler (lease requests) emit `agent.message` events addressed to an
// agent; this delivers them into that agent's running session as steering so it can rebase or release early.
// Only system senders are delivered: agent and SME messages already go through the A2A router, so delivering
// those again would echo them.
import type { AnyEvent } from "@agileforge/events";

export const SYSTEM_SENDERS = new Set(["integrator", "scheduler"]);

interface Steer {
  steer(projectId: string, agentId: string, text: string, followUp: boolean): Promise<boolean>;
}

/** The text an agent sees, or null when the event is not a system notice for that agent. */
export function noticeText(ev: AnyEvent): { agentId: string; text: string } | null {
  if (ev.type !== "agent.message" || !ev.agentId) return null;
  const p = ev.payload as { from?: string; to?: string; body?: string; kind?: string };
  if (!p.from || !SYSTEM_SENDERS.has(p.from) || p.to !== ev.agentId || !p.body) return null;
  return { agentId: ev.agentId, text: `[${p.from}${p.kind ? ` ${p.kind}` : ""}] ${p.body}` };
}

/** Subscribes to hub events; returns the unsubscribe. Delivery is best effort (an idle agent has no session). */
export function deliverNotices(onEvent: (fn: (ev: AnyEvent) => void) => () => void, sup: Steer): () => void {
  return onEvent((ev) => {
    const n = noticeText(ev);
    if (n) void sup.steer(ev.projectId, n.agentId, n.text, false).catch(() => false);
  });
}
