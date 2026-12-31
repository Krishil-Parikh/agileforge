// The project's story as chat lines: what was said in meetings, what was decided, and narrator lines for the rest.
// A message never changes once made (the web app keeps the first copy of an id). Owner: apps/gateway.
import type { AnyEvent } from "@agileforge/events";
import { approvalMessages, gateMessages } from "./questions.ts";
import type { Sources } from "./sources.ts";
import { clip, readableTurn } from "./text.ts";
import { clock, SME_ID, type WireMessage, wireAgentId, wireMeetId } from "./wire.ts";

const PHASE_LINE: Record<string, string> = {
  preflight: "Checking this machine for the tools the project needs.",
  ingesting: "Reading the repository, documents and datasets.",
  team_forming: "Forming the team.",
  kickoff: "Starting the pod meeting: the team debates the open questions.",
  docs_draft: "Writing the PRD, the technical approach and the design.",
  sme_review: "The documents are ready for your review.",
  sprint_planning: "Planning the sprint.",
  sprint_active: "The sprint is running.",
  sprint_review: "Sprint review: the team shows what it finished.",
  retro: "Retrospective.",
  verifying: "Verifying every requirement against the integrated code.",
};

const DOC_STEP: Record<string, string> = {
  "doc-prd": "The first draft of the PRD is written.",
  "doc-prd:retry": "The PRD was missing something and is rewritten.",
  "doc-ta": "The first draft of the technical approach is written.",
  "doc-ta:retry": "The technical approach was missing something and is rewritten.",
  "doc-design": "The first draft of the design is written.",
  "doc-design:retry": "The design was missing something and is rewritten.",
};

/** What a finished "doc-…" model call means for the reader. */
function documentStep(purpose: string): string | null {
  if (purpose.startsWith("doc-mermaid-fix")) return "Repaired a diagram in the documents.";
  if (purpose.startsWith("doc-consistency")) return "Corrected a place where the documents disagreed.";
  return DOC_STEP[purpose] ?? null;
}

export function displayName(src: Sources, id: string | null | undefined): string {
  if (!id) return "Scrum Master";
  if (id === "sme" || id === "human") return "You";
  if (id === "judge") return "Judge";
  return src.state.agents.find((a) => a.id === id)?.displayName ?? id;
}

/** Providers answer errors as JSON: keep the sentence in it. */
function plainError(text: string): string {
  return /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1] ?? text;
}

function narrate(ev: AnyEvent, src: Sources): string | null {
  switch (ev.type) {
    case "project.phase_changed":
      return ev.payload.to === "completed"
        ? "The final branch integrated is ready. Every requirement was verified."
        : (PHASE_LINE[ev.payload.to] ?? null);
    case "llm.usage":
      return documentStep(ev.payload.purpose);
    case "project.paused":
      return `The run is paused${ev.payload.reason ? `: ${ev.payload.reason}` : "."}`;
    case "project.resumed":
      return "The run resumed.";
    case "project.forked":
      return "Restarted from a checkpoint on a new timeline.";
    case "project.waiting":
      return /failed \d+ times/.test(ev.payload.reason)
        ? `The run stopped: ${ev.payload.reason}. Fix the cause, then press Resume.`
        : `Waiting for you: ${ev.payload.reason}.`;
    case "project.error":
      return ev.payload.willRetry
        ? `A step failed and will be tried again: ${clip(ev.payload.message, 240)}`
        : `The run stopped: ${clip(ev.payload.message, 240)}`;
    case "git.merged": {
      const title = src.state.tasks.find((t) => t.id === ev.payload.taskId)?.title ?? "";
      return `Done: ${ev.payload.taskId} ${title}`.trim();
    }
    case "git.conflict":
      return `Merge conflict on ${ev.payload.taskId}: ${ev.payload.files.join(", ")}`;
    case "task.stage_changed":
      return ev.payload.to === "blocked" && ev.taskId
        ? `${ev.taskId} is blocked${ev.payload.reason ? `: ${clip(ev.payload.reason, 240)}` : "."}`
        : null;
    case "supervisor.alert":
      return ev.payload.severity === "info" ? null : `Watch: ${clip(ev.payload.message, 240)}`;
    case "agent.crashed":
      return `${displayName(src, ev.agentId)} crashed${ev.payload.error ? `: ${clip(ev.payload.error, 200)}` : "."}`;
    // Only what a person has to fix; everything else is retried or falls back on its own.
    case "llm.error":
      return ev.payload.kind === "auth"
        ? `The model provider ${ev.payload.provider} refused the key, so the team uses the next model: ${clip(plainError(ev.payload.message), 240)}`
        : null;
    case "ingest.completed":
      return `Read the project: ${ev.payload.nodes} code symbols, ${ev.payload.chunks} text chunks, ${ev.payload.datasets} datasets.`;
    case "cost.budget_warning":
      if (ev.payload.scope === "budget_set") return `Project budget set to $${ev.payload.budgetUsd.toFixed(2)}.`;
      return `Budget (${ev.payload.scope}): $${ev.payload.spentUsd.toFixed(2)} of $${ev.payload.budgetUsd.toFixed(2)} spent.`;
    case "cost.budget_exceeded":
      return `Budget (${ev.payload.scope}): $${ev.payload.spentUsd.toFixed(2)} of $${ev.payload.budgetUsd.toFixed(2)} spent.`;
    default:
      return null;
  }
}

export function buildMessages(src: Sources): { ts: number; message: WireMessage }[] {
  const titleOf = (id: string) => (src.overview.backlog ?? []).find((t) => t.id === id)?.title ?? "";
  const out = [
    ...approvalMessages(src.approvals, (id) => displayName(src, id), titleOf),
    ...gateMessages(src.feed.story),
  ];
  let meet = "kickoff-01";
  let lastText = "";
  for (const ev of src.feed.story) {
    const base = { id: `e-${ev.seq}`, timestamp: clock(ev.ts) };
    if (ev.type === "meeting.started") meet = wireMeetId(ev.payload.meetingId);
    if (ev.type === "meeting.turn") {
      const sme = ev.agentId === "sme";
      const senderId = sme ? SME_ID : wireAgentId(ev.agentId ?? "sm");
      const text = readableTurn(ev.payload.text, ev.payload.round);
      const message = {
        ...base,
        meetId: wireMeetId(ev.payload.meetingId),
        senderId,
        senderName: displayName(src, ev.agentId),
        text,
      };
      if (text) out.push({ ts: ev.ts, message });
    } else if (ev.type === "meeting.decision") {
      const { question, decision, confidence, rationale } = ev.payload;
      const text = `Decided ${question}: ${decision} (${Math.round(confidence * 100)}% confident)\n\n${rationale}`;
      const meetId = wireMeetId(ev.payload.meetingId);
      out.push({ ts: ev.ts, message: { ...base, meetId, senderId: "agent-judge", senderName: "Judge", text } });
    } else if (ev.type === "agent.message") {
      const senderId = wireAgentId(ev.payload.from);
      const text = `To ${displayName(src, ev.payload.to)}: ${ev.payload.body}`;
      out.push({
        ts: ev.ts,
        message: { ...base, meetId: "team", senderId, senderName: displayName(src, ev.payload.from), text },
      });
    } else {
      const text = narrate(ev, src);
      // The same news again (a refused key is reported on every call) is not news.
      if (!text || text === lastText) continue;
      lastText = text;
      out.push({
        ts: ev.ts,
        message: { ...base, meetId: meet, senderId: "system", senderName: "AgileForge", text, kind: "system" },
      });
    }
  }
  return out.sort((a, b) => a.ts - b.ts);
}
