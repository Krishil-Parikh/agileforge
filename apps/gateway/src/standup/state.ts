// The state of one meeting after a list of events (port of the Standup reducer the web screens were designed against;
// see vendor/PROVENANCE.md). Input comes from events.ts, so it is trusted and never refused. Owner: apps/gateway.
import type { MeetingEventWire } from "./events.ts";

type P = Record<string, unknown>;
const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : []);

export interface Person {
  participant_id: string;
  display_name: string;
  participant_type: string;
  skill: string | null;
  role: string | null;
  status: string;
}

const SPOKEN = new Set([
  "statement",
  "brainstorm",
  "proposal",
  "challenge",
  "counterargument",
  "facilitator_intervention",
]);
const isSme = (t: string) => t === "business_sme" || t === "sme-01";

export class MeetingState {
  title = "";
  type = "custom";
  status = "created";
  startedAt: string | null = null;
  endedAt: string | null = null;
  people = new Map<string, Person>();
  questions = new Map<string, P>();
  decisions = new Map<string, P>();
  actions = new Map<string, P>();
  reviews = new Map<string, P & { comments: string[] }>();
  approvals = new Map<string, P>();
  risks: P[] = [];
  topic: string | null = null;
  speaker: string | null = null;
  summary = "";
  last = 0;
  elapsed = 0;

  constructor(events: readonly MeetingEventWire[]) {
    for (const e of events) this.apply(e);
  }

  get openQuestions(): P[] {
    return [...this.questions.values()].filter((q) => q.status === "open");
  }
  get openApprovals(): P[] {
    return [...this.approvals.values()].filter((a) => a.open);
  }

  private speak(id: string | null): void {
    if (!id) return;
    const before = this.speaker ? this.people.get(this.speaker) : undefined;
    if (before && before.participant_id !== id && before.status === "speaking") before.status = "listening";
    const p = this.people.get(id);
    if (!p || p.status === "needs_sme") return;
    p.status = "speaking";
    this.speaker = id;
  }

  private smeWaits(on: boolean): void {
    for (const p of this.people.values()) {
      if (p.participant_type !== "business_sme") continue;
      p.status = on ? "needs_sme" : p.status === "needs_sme" ? "listening" : p.status;
    }
  }

  private apply(e: MeetingEventWire): void {
    const p = e.payload;
    const meeting_id = e.meeting_id;
    switch (e.event_type) {
      case "meeting_created":
        this.title = s(p.title);
        this.type = s(p.meeting_type);
        break;
      case "meeting_started":
        this.startedAt = e.timestamp;
        break;
      case "meeting_ended":
        this.endedAt = e.timestamp;
        this.speaker = null;
        for (const x of this.people.values()) x.status = "finished";
        break;
      case "participant_joined":
        this.people.set(s(p.participant_id), {
          participant_id: s(p.participant_id),
          display_name: s(p.display_name),
          participant_type: s(p.participant_type),
          skill: p.skill ? s(p.skill) : null,
          role: null,
          status: "joined",
        });
        break;
      case "topic_started":
        this.topic = s(p.topic);
        break;
      case "topic_completed":
        if (this.topic === p.topic) this.topic = null;
        break;
      case "summary_generated":
        this.summary = s(p.text);
        break;
      case "clarification_requested":
      case "question":
        this.questions.set(s(p.question_id), {
          question_id: s(p.question_id),
          meeting_id,
          asked_by: e.actor_id,
          target: s(p.target) || "business_sme",
          text: s(p.text),
          status: "open",
          answer: null,
          answered_by: null,
          options: list(p.options),
          recommended: p.recommended ?? null,
          asked_at: e.timestamp,
          answered_at: null,
        });
        if (isSme(s(p.target) || "business_sme")) this.smeWaits(true);
        break;
      case "clarification_answered": {
        const q = this.questions.get(s(p.question_id));
        if (q)
          Object.assign(q, {
            status: "answered",
            answer: s(p.answer),
            answered_by: e.actor_id,
            answered_at: e.timestamp,
          });
        break;
      }
      case "decision_proposed":
        this.decisions.set(s(p.decision_id), {
          decision_id: s(p.decision_id),
          meeting_id,
          title: s(p.title),
          context: s(p.context),
          alternatives: list(p.alternatives),
          selected_option: null,
          status: "proposed",
          decided_by: null,
          proposed_by: e.actor_id,
          reason: "",
          timestamp: e.timestamp,
        });
        break;
      case "decision_accepted": {
        const d = this.decisions.get(s(p.decision_id));
        const decided_by = p.decided_by ?? e.actor_id;
        if (d)
          Object.assign(d, {
            status: "accepted",
            selected_option: p.selected_option ?? null,
            decided_by,
            reason: s(p.reason),
          });
        break;
      }
      case "action_item_created":
        this.actions.set(s(p.action_item_id), {
          action_item_id: s(p.action_item_id),
          meeting_id,
          owner_id: s(p.owner_id),
          description: s(p.description),
          status: "open",
          due_reference: null,
          created_at: e.timestamp,
          completed_at: null,
        });
        break;
      case "risk_raised":
        this.risks.push({
          risk_id: s(p.risk_id),
          text: s(p.text),
          severity: s(p.severity) || "medium",
          raised_by: e.actor_id,
        });
        break;
      case "document_review_started":
        this.reviews.set(s(p.path), {
          document_path: s(p.path),
          meeting_id,
          reviewer_id: p.reviewer_id ?? e.actor_id,
          status: "in_review",
          comments: [],
          reviewed_at: null,
        });
        break;
      case "document_approved":
      case "document_changes_requested": {
        const r = this.reviews.get(s(p.path));
        const status = e.event_type === "document_approved" ? "approved" : "changes_requested";
        if (r) Object.assign(r, { status, reviewed_at: e.timestamp, comments: [...r.comments, ...list(p.comments)] });
        break;
      }
      case "sme_approval_requested": {
        const { request_id, subject, ...extra } = p;
        this.approvals.set(s(request_id), {
          request_id: s(request_id),
          subject: s(subject),
          requested_by: e.actor_id,
          open: true,
          approved: null,
          comment: "",
          extra,
        });
        this.smeWaits(true);
        break;
      }
      case "sme_approved":
      case "sme_rejected": {
        const a = this.approvals.get(s(p.request_id));
        if (a) Object.assign(a, { open: false, approved: e.event_type === "sme_approved", comment: s(p.comment) });
        break;
      }
    }
    if (SPOKEN.has(e.event_type)) this.speak(e.actor_id);
    if (!this.endedAt && !this.openQuestions.length && !this.openApprovals.length) this.smeWaits(false);
    this.last = e.sequence_number;
    this.elapsed = e.elapsed_seconds;
    this.status = this.derive();
  }

  private derive(): string {
    if (this.endedAt) return "completed";
    if (!this.startedAt) return this.people.size ? "waiting_for_participants" : "created";
    if (this.openApprovals.length) return "awaiting_approval";
    if (this.openQuestions.length) return "waiting_for_sme";
    return [...this.reviews.values()].some((r) => r.status === "in_review") ? "reviewing" : "active";
  }
}
