// Every decision the run waits on, as question cards: the approvals, plus the two gates that are not approvals in the
// daemon (the proposed team, the document review). Owner: apps/gateway.
import type { AnyEvent, ApprovalView } from "@agileforge/events";
import { clip } from "./text.ts";
import type { WireMessage } from "./wire.ts";
import { clock, SME_ID } from "./wire.ts";

export interface Option {
  id: string;
  label: string;
}

/** Kinds that arise from a click already made on this screen; showing them as a new question would be noise. */
const SILENT = new Set(["sme_doc_review"]);

export function optionsOf(a: ApprovalView): Option[] {
  const raw = a.payload.options;
  if (Array.isArray(raw))
    return raw
      .map((o) => (typeof o === "string" ? { id: o, label: o } : (o as Option)))
      .filter((o) => typeof o?.id === "string")
      .map((o) => ({ id: o.id, label: o.label ?? o.id }));
  return [
    { id: "approve", label: "Approve" },
    { id: "reject", label: "Decline" },
  ];
}

export function contextOf(a: ApprovalView, titleOf: (taskId: string) => string = () => ""): string {
  const p = a.payload as {
    why?: string;
    command?: string;
    impact?: string;
    undo?: string;
    diff?: string;
    args?: { command?: string };
    plan?: { taskIds?: string[]; notes?: string[] };
  };
  const command = p.command ?? p.args?.command;
  return [
    p.why,
    command ? `Command: ${command}` : "",
    p.impact ? `Impact: ${p.impact}` : "",
    p.undo ? `To undo: ${p.undo}` : "",
    p.plan?.taskIds?.length
      ? `Tasks:\n${p.plan.taskIds.map((id) => `- ${id} ${titleOf(id)}`.trimEnd()).join("\n")}`
      : "",
    p.plan?.notes?.length ? `Notes:\n${p.plan.notes.map((n) => `- ${n}`).join("\n")}` : "",
    p.diff ? clip(p.diff, 1500) : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function answerText(a: ApprovalView): string {
  const r = (a.response ?? {}) as { option?: string; text?: string; reason?: string };
  const label = r.option ? (optionsOf(a).find((o) => o.id === r.option)?.label ?? r.option) : "";
  const verb = { approved: "Approve", rejected: "Decline", skipped: "Skipped" }[a.status as string] ?? "Answered";
  return [label || verb, r.text ?? r.reason].filter(Boolean).join(": ");
}

export function approvalMessages(
  approvals: ApprovalView[],
  nameOf: (id: string | null) => string,
  titleOf?: (taskId: string) => string,
) {
  const out: { ts: number; message: WireMessage }[] = [];
  for (const a of approvals) {
    if (SILENT.has(a.kind)) continue;
    const meeting = a.kind === "debate_deadlock";
    const meetId = meeting ? "kickoff-01" : "decisions";
    out.push({
      ts: a.createdAt,
      message: {
        id: `q-${a.id}`,
        meetId,
        senderId: "agent-sm",
        senderName: a.agentId ? nameOf(a.agentId) : "Scrum Master",
        text: a.title,
        timestamp: clock(a.createdAt),
        kind: "question",
        question: {
          id: a.id,
          context: contextOf(a, titleOf),
          kind: meeting ? "meeting" : "approval",
          options: optionsOf(a).map((o) => o.label),
        },
      },
    });
    if (a.status !== "pending")
      out.push({
        ts: a.resolvedAt ?? a.createdAt,
        message: answer(a.id, meetId, answerText(a), a.resolvedAt ?? a.createdAt),
      });
  }
  return out;
}

const answer = (qid: string, meetId: string, text: string, ts: number): WireMessage => ({
  id: `a-${qid}`,
  meetId,
  senderId: SME_ID,
  senderName: "You",
  text,
  timestamp: clock(ts),
  kind: "answer",
  answersQuestion: qid,
});

/** The team gate and the document gate, read off the phase changes: entering asks, leaving answers. */
export function gateMessages(story: readonly AnyEvent[]) {
  const out: { ts: number; message: WireMessage }[] = [];
  let team: string | null = null;
  let docs: string | null = null;
  let phase = "initializing";
  for (const ev of story) {
    if (ev.type === "project.waiting" && phase === "team_forming" && !team) {
      team = `team-${ev.seq}`;
      out.push({
        ts: ev.ts,
        message: {
          id: `q-${team}`,
          meetId: "decisions",
          senderId: "agent-sm",
          senderName: "Scrum Master",
          text: "Approve the proposed team?",
          timestamp: clock(ev.ts),
          kind: "question",
          question: {
            id: team,
            kind: "approval",
            context: "You can add or remove developers first, on the kickoff screen or under Workbench → Team.",
            options: ["Approve"],
          },
        },
      });
    }
    if (ev.type !== "project.phase_changed") continue;
    phase = ev.payload.to;
    if (ev.payload.from === "team_forming" && team) {
      out.push({ ts: ev.ts, message: answer(team, "decisions", "Approve", ev.ts) });
      team = null;
    }
    if (ev.payload.from === "sme_review" && docs) {
      const ok = ev.payload.to === "sprint_planning";
      out.push({ ts: ev.ts, message: answer(docs, "documents", ok ? "Approve" : "Changes requested", ev.ts) });
      docs = null;
    }
    if (ev.payload.to === "sme_review") {
      docs = `docs-${ev.seq}`;
      out.push({
        ts: ev.ts,
        message: {
          id: `q-${docs}`,
          meetId: "documents",
          senderId: "agent-sm",
          senderName: "Scrum Master",
          text: "Accept the PRD, the technical approach and the design?",
          timestamp: clock(ev.ts),
          kind: "question",
          question: {
            id: docs,
            kind: "documents",
            context: "The team builds from these three documents. Read them, then accept them or say what to change.",
            options: ["Approve", "Decline"],
          },
        },
      });
    }
  }
  return out;
}
