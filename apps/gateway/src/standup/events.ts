// The project's ceremonies as Standup meeting events (contract: apps/web/src/views/standup/models/meeting-events.ts).
// Derived from the event log alone and in order, so the same log always gives the same sequence numbers and a stream
// can resume. The sprint-planning and document gates are shown as meetings too: they are where the SME decides.
import type { AnyEvent, ApprovalView } from "@agileforge/events";
import { contextOf, optionsOf } from "../workspace/questions.ts";
import { parseCluster, parseStandup, readableTurn, updateText } from "../workspace/text.ts";
import { SME_ID, wireAgentId } from "../workspace/wire.ts";

export interface MeetingEventWire {
  event_id: string;
  event_type: string;
  meeting_id: string;
  workspace_id: string;
  sequence_number: number;
  timestamp: string;
  elapsed_seconds: number;
  actor_id: string | null;
  target_id: string | null;
  payload: Record<string, unknown>;
  schema_version: number;
  correlation_id: string;
}

export interface Seat {
  id: string;
  name: string;
  role: string;
  skill: string | null;
}

const TYPE: Record<string, string> = {
  kickoff: "discovery",
  standup: "daily_standup",
  review: "sprint_review",
  retro: "sprint_retrospective",
};
const TITLE: Record<string, string> = {
  kickoff: "Kickoff debate",
  standup: "Standup",
  review: "Sprint review",
  retro: "Retrospective",
};

class Recorder {
  readonly events: MeetingEventWire[] = [];
  private readonly people = new Set<string>();
  topic = "";
  over = false;
  constructor(
    readonly id: string,
    readonly workspaceId: string,
    readonly start: number,
    private readonly seats: Map<string, Seat>,
  ) {}

  add(ts: number, type: string, payload: Record<string, unknown> = {}, actor: string | null = null): void {
    if (this.over) return;
    const n = this.events.length + 1;
    const last = this.events.at(-1)?.elapsed_seconds ?? 0;
    this.events.push({
      event_id: `${this.id}-${n}`,
      event_type: type,
      meeting_id: this.id,
      workspace_id: this.workspaceId,
      sequence_number: n,
      timestamp: new Date(ts).toISOString(),
      elapsed_seconds: Math.max(last, (ts - this.start) / 1000),
      actor_id: actor,
      target_id: null,
      payload,
      schema_version: 1,
      correlation_id: this.id,
    });
    if (type === "meeting_ended") this.over = true;
  }

  join(ts: number, daemonId: string): string {
    const pid = wireAgentId(daemonId);
    if (this.people.has(pid)) return pid;
    this.people.add(pid);
    const seat = this.seats.get(daemonId);
    const type =
      pid === SME_ID
        ? "business_sme"
        : pid === "agent-sm"
          ? "scrum_master"
          : seat?.role === "developer"
            ? "developer"
            : "reviewer";
    const name = pid === SME_ID ? "You" : (seat?.name ?? (daemonId === "judge" ? "Judge" : daemonId));
    this.add(ts, "participant_joined", {
      participant_id: pid,
      display_name: name,
      participant_type: type,
      skill: seat?.skill ?? null,
    });
    return pid;
  }

  setTopic(ts: number, topic: string): void {
    if (!topic || topic === this.topic) return;
    if (this.topic) this.add(ts, "topic_completed", { topic: this.topic });
    this.topic = topic;
    this.add(ts, "topic_started", { topic });
  }
}

export interface MeetingLog {
  id: string;
  title: string;
  type: string;
  events: MeetingEventWire[];
}

export function meetingLogs(o: {
  workspaceId: string;
  story: readonly AnyEvent[];
  approvals: readonly ApprovalView[];
  seats: Seat[];
}): MeetingLog[] {
  const seats = new Map(o.seats.map((s) => [s.id, s]));
  const byName = new Map(o.seats.map((s) => [s.name, s.id]));
  const approvals = new Map(o.approvals.map((a) => [a.id, a]));
  const logs = new Map<string, MeetingLog & { rec: Recorder }>();
  /** Decision questions asked inside a meeting: approval id → its recorder. */
  const asked = new Map<string, Recorder>();
  let questions = new Map<string, string>();

  const open = (id: string, title: string, type: string, ts: number, people: string[]): Recorder => {
    const rec = new Recorder(id, o.workspaceId, ts, seats);
    rec.add(ts, "meeting_created", { title, meeting_type: type, control_mode: "human" });
    for (const p of [...people, "sme"]) rec.join(ts, p);
    rec.add(ts, "meeting_started");
    logs.set(id, { id, title, type, events: rec.events, rec });
    return rec;
  };

  for (const ev of o.story) {
    if (ev.type === "meeting.started") {
      const { meetingId: id, kind, participants } = ev.payload;
      if (logs.has(id)) continue; // a retried phase starts the same meeting again
      const n = /^[a-z]+-(\d+)(?:-(\d+))?$/.exec(id);
      const title = `${TITLE[kind] ?? kind}${n ? ` — sprint ${n[1]}${n[2] ? `, #${n[2]}` : ""}` : ""}`;
      open(id, title, TYPE[kind] ?? "custom", ev.ts, participants);
    } else if (ev.type === "meeting.turn") {
      const rec = logs.get(ev.payload.meetingId)?.rec;
      if (!rec) continue;
      const cluster = parseCluster(ev.payload.text);
      if (cluster) questions = new Map((cluster.questions ?? []).map((q) => [q.id, q.question]));
      turn(rec, ev, questions, byName);
    } else if (ev.type === "meeting.decision") {
      const rec = logs.get(ev.payload.meetingId)?.rec;
      if (!rec) continue;
      const { question, decision, confidence, rationale } = ev.payload;
      const judge = rec.join(ev.ts, "judge");
      const id = `dec-${ev.seq}`;
      rec.add(
        ev.ts,
        "decision_proposed",
        { decision_id: id, title: questions.get(question) ?? question, context: rationale },
        judge,
      );
      const reason = `${rationale} (${Math.round(confidence * 100)}% confident)`;
      rec.add(
        ev.ts,
        "decision_accepted",
        { decision_id: id, selected_option: decision, decided_by: judge, reason },
        judge,
      );
    } else if (ev.type === "meeting.ended") {
      const rec = logs.get(ev.payload.meetingId)?.rec;
      if (!rec || rec.over) continue;
      if (rec.topic) rec.add(ev.ts, "topic_completed", { topic: rec.topic });
      if (ev.payload.summaryPath) rec.add(ev.ts, "document_created", { path: ev.payload.summaryPath });
      rec.add(ev.ts, "meeting_ended");
    } else if (ev.type === "approval.requested") {
      const a = approvals.get(ev.payload.approvalId);
      if (!a) continue;
      if (a.kind === "sprint_plan") {
        const rec = open(`planning-${a.id}`, a.title, "sprint_planning", ev.ts, ["sm-01"]);
        rec.add(ev.ts, "proposal", { text: contextOf(a) || a.title }, "agent-sm");
        rec.add(
          ev.ts,
          "sme_approval_requested",
          { request_id: a.id, subject: a.title, kind: "approval", options: optionsOf(a).map((x) => x.label) },
          "agent-sm",
        );
        asked.set(a.id, rec);
      } else if (a.kind === "debate_deadlock") {
        const rec = logs.get("kickoff")?.rec;
        if (!rec) continue;
        const options = optionsOf(a).map((x) => x.label);
        rec.add(
          ev.ts,
          "clarification_requested",
          { question_id: a.id, text: a.title, target: "business_sme", options },
          "agent-sm",
        );
        asked.set(a.id, rec);
      }
    } else if (ev.type === "approval.resolved") {
      const a = approvals.get(ev.payload.approvalId);
      const rec = asked.get(ev.payload.approvalId);
      if (!a || !rec) continue;
      const r = (a.response ?? {}) as { option?: string; text?: string };
      if (a.kind === "sprint_plan") {
        const ok = a.status === "approved";
        rec.add(ev.ts, ok ? "sme_approved" : "sme_rejected", { request_id: a.id, comment: r.text ?? "" }, SME_ID);
        rec.add(ev.ts, "meeting_ended");
      } else {
        const answer = [r.option, r.text].filter(Boolean).join(": ") || String(a.status);
        rec.add(ev.ts, "clarification_answered", { question_id: a.id, answer }, SME_ID);
      }
    } else if (ev.type === "project.phase_changed") {
      if (ev.payload.to === "sme_review") {
        const id = `documents-${ev.seq}`;
        const rec = open(id, "Document review", "prd_review", ev.ts, ["sm-01"]);
        const paths = ["PRD.md", "TECHNICAL_APPROACH.md", "DESIGN.md"];
        for (const path of paths) rec.add(ev.ts, "document_review_started", { path, reviewer_id: SME_ID }, "agent-sm");
        const subject = "Accept the PRD, the technical approach and the design?";
        rec.add(
          ev.ts,
          "sme_approval_requested",
          { request_id: `docs-${ev.seq}`, subject, kind: "documents", options: ["Approve", "Decline"] },
          "agent-sm",
        );
      }
      if (ev.payload.from === "sme_review") {
        const log = [...logs.values()].reverse().find((l) => l.type === "prd_review");
        const request = log?.id.replace("documents-", "docs-");
        const ok = ev.payload.to === "sprint_planning";
        log?.rec.add(ev.ts, ok ? "sme_approved" : "sme_rejected", { request_id: request, comment: "" }, SME_ID);
        for (const path of ["PRD.md", "TECHNICAL_APPROACH.md", "DESIGN.md"])
          log?.rec.add(ev.ts, ok ? "document_approved" : "document_changes_requested", { path }, SME_ID);
        log?.rec.add(ev.ts, "meeting_ended");
      }
    }
  }
  return [...logs.values()].map(({ rec: _rec, ...l }) => l);
}

function turn(
  rec: Recorder,
  ev: AnyEvent & { type: "meeting.turn" },
  questions: Map<string, string>,
  byName: Map<string, string>,
): void {
  const { text, round, question, stance, unverified } = ev.payload;
  const actor = rec.join(ev.ts, ev.agentId ?? "sm-01");
  if (/^# Standup/.test(text)) {
    for (const u of parseStandup(text)) {
      const who = rec.join(ev.ts, byName.get(u.name) ?? u.name);
      rec.add(ev.ts, "statement", { text: updateText(u) }, who);
      u.blockers.forEach((b, i) => {
        rec.add(ev.ts, "risk_raised", { risk_id: `risk-${ev.seq}-${who}-${i}`, text: b, severity: "high" }, who);
      });
      u.doing.forEach((d, i) => {
        rec.add(
          ev.ts,
          "action_item_created",
          { action_item_id: `act-${ev.seq}-${who}-${i}`, owner_id: who, description: d },
          who,
        );
      });
    }
    return;
  }
  const topic =
    question && !["brief", "evidence", "review"].includes(question) ? (questions.get(question) ?? question) : "";
  rec.setTopic(ev.ts, topic || (round === 0 ? "Brief" : round === 1 ? "Proposals" : rec.topic));
  const type =
    round === 1 && rec.id === "kickoff" ? "proposal" : stance && round >= 2 ? "counterargument" : "statement";
  const body = readableTurn(text, round);
  rec.add(ev.ts, type, { text: body || "(no words)" }, actor);
  if (unverified?.length)
    rec.add(
      ev.ts,
      "facilitator_intervention",
      { text: `Citations that do not resolve: ${unverified.join(", ")}` },
      "agent-sm",
    );
}
