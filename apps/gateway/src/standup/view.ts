// What the Standup screen shows of a meeting: people by urgency, a toned timeline, a plain-text transcript.
// Ported with state.ts from the same reference (see vendor/PROVENANCE.md). Owner: apps/gateway.
import type { MeetingEventWire, MeetingLog } from "./events.ts";
import { MeetingState } from "./state.ts";

const URGENCY = [
  "needs_sme",
  "blocked",
  "speaking",
  "thinking",
  "waiting",
  "reviewing",
  "listening",
  "joined",
  "finished",
  "left",
];
const BADGE: Record<string, string> = {
  needs_sme: "needs you",
  blocked: "blocked",
  speaking: "speaking",
  waiting: "waiting for an answer",
  listening: "listening",
};
const TONE: Record<string, string> = {
  counterargument: "warn",
  challenge: "warn",
  risk_raised: "warn",
  sme_rejected: "danger",
  document_changes_requested: "danger",
  decision_accepted: "success",
  sme_approved: "success",
  document_approved: "success",
  clarification_requested: "ask",
  sme_approval_requested: "ask",
  facilitator_intervention: "info",
};

export function formatElapsed(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  return [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

export function describe(e: MeetingEventWire, st: MeetingState): string {
  const p = e.payload as Record<string, string | undefined>;
  const name = (id?: string) => st.people.get(id ?? "")?.display_name ?? id ?? "someone";
  switch (e.event_type) {
    case "meeting_created":
      return `Meeting created: ${p.title}`;
    case "meeting_started":
      return "Meeting started";
    case "meeting_ended":
      return "Meeting ended";
    case "participant_joined":
      return `${p.display_name} joined`;
    case "topic_started":
      return `Topic: ${p.topic}`;
    case "topic_completed":
      return `Topic done: ${p.topic}`;
    case "risk_raised":
      return `Risk (${p.severity}): ${p.text}`;
    case "decision_proposed":
      return `Decision proposed: ${p.title}`;
    case "decision_accepted":
      return `Decided: ${st.decisions.get(p.decision_id ?? "")?.title ?? ""} -> ${p.selected_option}`;
    case "action_item_created":
      return `Action item for ${name(p.owner_id)}: ${p.description}`;
    case "document_created":
      return `Document created: ${p.path}`;
    case "document_review_started":
      return `Review of ${p.path} started`;
    case "document_approved":
      return `Document approved: ${p.path}`;
    case "document_changes_requested":
      return `Changes requested on ${p.path}`;
    case "sme_approval_requested":
      return `Your approval is needed: ${p.subject}`;
    case "sme_approved":
      return `You approved${p.comment ? `: ${p.comment}` : ""}`;
    case "sme_rejected":
      return `You asked for changes${p.comment ? `: ${p.comment}` : ""}`;
    default:
      return p.text ?? p.answer ?? e.event_type.replace(/_/g, " ");
  }
}

export function buildView(log: MeetingLog, o: { at?: number; now?: number; autopilot: boolean }) {
  const events = o.at === undefined ? log.events : log.events.filter((e) => e.sequence_number <= o.at!);
  const st = new MeetingState(events);
  const running = o.at === undefined && st.startedAt && !st.endedAt;
  const elapsed = running
    ? Math.max(st.elapsed, ((o.now ?? Date.now()) - Date.parse(st.startedAt!)) / 1000)
    : st.elapsed;
  const people = [...st.people.values()].sort(
    (a, b) => URGENCY.indexOf(a.status) - URGENCY.indexOf(b.status) || a.display_name.localeCompare(b.display_name),
  );
  const view = {
    meeting_id: log.id,
    title: log.title,
    meeting_type: log.type,
    status: st.status,
    control_mode: o.autopilot ? "autopilot" : "human",
    started_at: st.startedAt,
    elapsed_seconds: elapsed,
    elapsed: formatElapsed(elapsed),
    remaining_seconds: null,
    paused: false,
    current_topic: st.topic,
    active_speaker: st.speaker,
    pending_question: st.openQuestions[0] ?? null,
    open_questions: st.openQuestions,
    participants: people.map((p) => ({
      ...p,
      badge: BADGE[p.status] ?? "",
      speaking: p.status === "speaking" && p.participant_id === st.speaker,
      needs_sme: p.status === "needs_sme",
    })),
    decisions: [...st.decisions.values()],
    action_items: [...st.actions.values()],
    reviews: [...st.reviews.values()],
    risks: st.risks,
    dependencies: [],
    approvals_open: st.openApprovals,
    summary: st.summary,
    last_sequence: st.last,
    recent: events.slice(-40).map((e) => ({
      sequence: e.sequence_number,
      event_type: e.event_type,
      kind: `standup.${e.event_type}`,
      elapsed: formatElapsed(e.elapsed_seconds),
      actor_id: e.actor_id,
      actor_name: st.people.get(e.actor_id ?? "")?.display_name ?? "Meeting",
      text: describe(e, st),
      tone: TONE[e.event_type] ?? "plain",
    })),
  };
  return { view, state: st };
}

export function meetingRow(log: MeetingLog, workspaceId: string, autopilot: boolean) {
  const st = new MeetingState(log.events);
  return {
    meeting_id: log.id,
    workspace_id: workspaceId,
    title: log.title,
    meeting_type: log.type,
    status: st.status,
    control_mode: autopilot ? "autopilot" : "human",
    started_at: st.startedAt,
    ended_at: st.endedAt,
    duration_limit_seconds: null,
    open_questions: st.openQuestions.length + st.openApprovals.length,
    decisions: st.decisions.size,
    action_items: st.actions.size,
    participants: st.people.size,
    last_sequence: st.last,
  };
}

export function transcript(log: MeetingLog): string {
  const st = new MeetingState(log.events);
  return `${log.events
    .map((e) => {
      const who = st.people.get(e.actor_id ?? "")?.display_name;
      return `${e.timestamp.slice(11, 19)}Z [${formatElapsed(e.elapsed_seconds)}] ${who ? `${who} — ` : ""}${describe(e, st)}`;
    })
    .join("\n")}\n`;
}
