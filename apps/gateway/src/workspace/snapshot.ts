// Builds the whole workspace the web app shows from the daemon's state and the event feed. Pure. Owner: apps/gateway.
import type { AgentView } from "@agileforge/events";
import { buildMessages } from "./messages.ts";
import type { Sources } from "./sources.ts";
import {
  type AgentStatus,
  clock,
  phaseOf,
  SME_ID,
  type WireAgent,
  type WireMessage,
  type WireSnapshot,
  wireAgentId,
  wireMeetId,
} from "./wire.ts";

const COLORS = ["#161616", "#2F5D50", "#8A5A00", "#3B4A6B", "#7A2E2E", "#5B4B8A", "#4A4A4A"];
const ROLE: Record<string, string> = {
  scrum_master: "Scrum Master",
  architect: "Architect",
  developer: "Developer",
  qa: "QA Engineer",
  verifier: "Verifier",
};
const KIND_TITLE: Record<string, string> = { standup: "Standup", review: "Sprint review", retro: "Retrospective" };
const RUNNING = ["working", "merging", "qa_testing"];

function agents(src: Sources): WireAgent[] {
  const { state, feed } = src;
  const live = openMeetings(src);
  const lastTurn = [...feed.of("meeting.turn")].reverse().find((t) => live.has(t.payload.meetingId));
  const status = (a: AgentView): AgentStatus => {
    if (state.project.phase === "completed") return "complete";
    if (lastTurn?.agentId === a.id) return "speaking";
    const task = state.tasks.find((t) => t.id === a.taskId);
    if (
      ["blocked", "needs_human_answer", "needs_human_review"].includes(task?.stage ?? "") ||
      a.status === "error" ||
      a.status === "waiting_input"
    )
      return "blocked";
    if (task && RUNNING.includes(task.stage)) return "active";
    return ["idle", "stopped", "paused"].includes(a.status) ? "idle" : "active";
  };
  const team = state.agents.map((a, i): WireAgent => {
    const task = state.tasks.find((t) => t.id === a.taskId);
    const lane = a.lane && a.lane !== "qa" ? `${a.lane[0]!.toUpperCase()}${a.lane.slice(1)} ` : "";
    return {
      id: wireAgentId(a.id),
      name: a.displayName,
      role: a.role === "developer" ? `${lane}Developer` : (ROLE[a.role] ?? a.role),
      status: status(a),
      activeTask: task ? `${task.id} ${task.title}` : (a.doing ?? undefined),
      claimedSkill: a.skills[0],
      activeBranch: task?.branch ?? undefined,
      contextUsagePercent: Math.round(a.contextPct <= 1 ? a.contextPct * 100 : a.contextPct),
      avatarColor: COLORS[i % COLORS.length],
      terminal: feed.terminalOf(a.id).slice(-80),
    };
  });
  return [...team, { id: SME_ID, name: "You", role: "Business SME (you)", status: "idle", avatarColor: "#E60000" }];
}

function openMeetings({ feed }: Sources): Set<string> {
  const open = new Set(feed.of("meeting.started").map((e) => e.payload.meetingId));
  for (const e of feed.of("meeting.ended")) open.delete(e.payload.meetingId);
  return open;
}

function meets(src: Sources): WireSnapshot["meets"] {
  const { feed, state } = src;
  const open = openMeetings(src);
  const seen = new Map<string, string>();
  for (const e of feed.of("meeting.started")) seen.set(e.payload.meetingId, e.payload.kind);
  const rate = (id: string) => {
    const d = feed.of("meeting.decision").filter((e) => e.payload.meetingId === id);
    return d.length ? Math.round((d.reduce((n, e) => n + e.payload.confidence, 0) / d.length) * 100) : 0;
  };
  // Intensity: the share of turns that take an explicit position (0 for a status round).
  const intensity = (id: string) => {
    const t = feed.of("meeting.turn").filter((e) => e.payload.meetingId === id);
    return t.length ? Math.round((t.filter((e) => e.payload.stance).length / t.length) * 100) : 0;
  };
  const kickoff = {
    id: "kickoff-01",
    title: `Kickoff meeting: ${state.project.name}`,
    status: (!seen.has("kickoff") ? "scheduled" : open.has("kickoff") ? "live" : "completed") as "live",
    consensusRate: rate("kickoff"),
    debateIntensity: intensity("kickoff"),
  };
  seen.delete("kickoff");
  return [
    kickoff,
    ...[...seen].map(([id, kind]) => {
      const n = /-(\d+)-(\d+)$/.exec(id)?.[2];
      return {
        id: wireMeetId(id),
        title: `${KIND_TITLE[kind] ?? kind}${n ? ` ${n}` : ""}`,
        status: (open.has(id) ? "live" : "completed") as "live" | "completed",
        consensusRate: rate(id),
        debateIntensity: intensity(id),
      };
    }),
  ];
}

const SPRINT_PHASE: Record<string, string> = {
  planned: "Planned",
  active: "Building",
  review: "In review",
  completed: "Finished",
};

function edges(src: Sources): WireSnapshot["edges"] {
  const { state } = src;
  const out: WireSnapshot["edges"] = [];
  for (const a of state.agents) {
    if (a.role === "scrum_master") continue;
    const task = state.tasks.find((t) => t.assignedAgentId === a.id && RUNNING.includes(t.stage));
    const target = wireAgentId(a.id);
    out.push({ id: `e-sm-${a.id}`, source: "agent-sm", target, label: task?.id, isActive: !!task, latencyMs: 0 });
  }
  const pending = src.approvals.some((a) => a.status === "pending");
  out.push({ id: "e-sme", source: SME_ID, target: "agent-sm", label: "Decisions", isActive: pending, latencyMs: 0 });
  for (const c of state.contracts ?? [])
    for (const consumer of c.consumerAgentIds)
      out.push({
        id: `e-contract-${c.id}-${consumer}`,
        source: wireAgentId(c.ownerAgentId),
        target: wireAgentId(consumer),
        label: c.name,
        isActive: c.status === "proposed",
        latencyMs: 0,
      });
  return out;
}

export function buildSnapshot(src: Sources, notes: { ts: number; message: WireMessage }[] = []): WireSnapshot {
  const { state, feed, overview } = src;
  const messages = [...buildMessages(src), ...notes].sort((a, b) => a.ts - b.ts);
  const today = new Date().setHours(0, 0, 0, 0);
  const merges = feed.of("git.merged");
  return {
    workspaceId: state.project.id,
    version: 0,
    phaseId: phaseOf(state.project.phase),
    agents: agents(src),
    messages: messages.map((m) => m.message),
    skills: src.skills.map((s) => ({
      id: `skill-${s.name}`,
      name: s.name,
      instructions: s.description,
      claimedCount: state.agents.filter((a) => a.skills.includes(s.name)).length,
    })),
    artifacts: src.artifacts,
    meets: meets(src),
    sprints: overview.sprints.map((s) => ({
      id: `sprint-${s.number}`,
      number: String(s.number),
      title: s.goal,
      phase: SPRINT_PHASE[s.status] ?? s.status,
      progress: s.tasks ? Math.round((s.done / s.tasks) * 100) : 0,
      status: s.status === "completed" ? "completed" : "active",
    })),
    edges: edges(src),
    metrics: {
      totalMessagesToday: messages.filter((m) => m.ts >= today).length,
      totalPRs: merges.length,
      prHistory: merges.map((e, i) => ({ time: clock(e.ts).slice(0, 5), prs: i + 1 })),
    },
    processedEventIds: [],
  };
}
