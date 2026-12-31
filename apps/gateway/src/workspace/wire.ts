// The workspace contract the web app reads (apps/web/src/domain/types.ts, docs/backend-contract.md). Owner: apps/gateway.
export type PhaseId = "kickoff" | "brainstorm" | "prd" | "build" | "review" | "ship";
export type AgentStatus = "idle" | "active" | "speaking" | "blocked" | "complete";

export interface WireAgent {
  id: string;
  name: string;
  role: string;
  status: AgentStatus;
  activeTask?: string;
  claimedSkill?: string;
  activeBranch?: string;
  contextUsagePercent?: number;
  avatarColor?: string;
  terminal?: string[];
}

export interface WireQuestion {
  id: string;
  context: string;
  kind: "meeting" | "approval" | "documents";
  options?: string[];
  recommended?: string;
}

export interface WireMessage {
  id: string;
  meetId: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: string;
  kind?: "question" | "system" | "answer";
  question?: WireQuestion;
  answersQuestion?: string;
}

export interface WireArtifactVersion {
  version: string;
  timestamp: string;
  author: string;
  summary: string;
  diffAdditions: string[];
  diffDeletions: string[];
  acceptedBy: string[];
}

export interface WireArtifact {
  id: string;
  title: string;
  filename: string;
  status: "approved" | "in_review" | "draft";
  currentVersion: string;
  acceptedCount: number;
  totalRequired: number;
  versions?: WireArtifactVersion[];
  markdownContent?: string;
  acceptedBy?: string[];
}

export interface WireSnapshot {
  workspaceId: string;
  version: number;
  phaseId: PhaseId;
  agents: WireAgent[];
  messages: WireMessage[];
  skills: { id: string; name: string; instructions?: string; claimedCount: number }[];
  artifacts: WireArtifact[];
  meets: {
    id: string;
    title: string;
    status: "live" | "completed" | "scheduled";
    consensusRate: number;
    debateIntensity: number;
  }[];
  sprints: {
    id: string;
    number: string;
    title: string;
    phase: string;
    progress: number;
    status: "active" | "completed";
  }[];
  edges: { id: string; source: string; target: string; label?: string; isActive: boolean; latencyMs: number }[];
  metrics: { totalMessagesToday: number; totalPRs: number; prHistory: { time: string; prs: number }[] };
  processedEventIds: string[];
}

export interface WireEvent {
  eventId: string;
  workspaceId: string;
  occurredAt: string;
  version: number;
  type: string;
  payload: unknown;
}

const PHASES: Record<string, PhaseId> = {
  initializing: "kickoff",
  preflight: "kickoff",
  ingesting: "kickoff",
  team_forming: "kickoff",
  kickoff: "brainstorm",
  docs_draft: "prd",
  sme_review: "prd",
  sprint_planning: "build",
  sprint_active: "build",
  sprint_review: "review",
  retro: "review",
  verifying: "review",
  completed: "ship",
};
/** The web app's six stages, from the daemon's thirteen lifecycle phases. */
export const phaseOf = (phase: string): PhaseId => PHASES[phase] ?? "kickoff";

export const SME_ID = "sme-01";
/** The scrum master is `agent-sm` on the wire (the UI places it at the centre); everyone else keeps their id. */
export function wireAgentId(id: string): string {
  if (id === "sme" || id === "human") return SME_ID;
  return /^sm(-|$)/.test(id) ? "agent-sm" : `agent-${id}`;
}

/** `standup-2-3` → `s2-standup-3` (the UI groups meetings under a sprint by the leading number). */
export function wireMeetId(meetingId: string): string {
  const m = /^([a-z]+)-(\d+)(?:-(\d+))?$/.exec(meetingId);
  if (m) return `s${m[2]}-${m[1]}${m[3] ? `-${m[3]}` : ""}`;
  return meetingId === "kickoff" ? "kickoff-01" : meetingId;
}

export const clock = (ts: number): string => new Date(ts).toTimeString().slice(0, 8);
