// What the SME does on the shared screens, as daemon calls (contract: POST /workspace/{id}/commands).
// Owner: apps/gateway.
import type { ApprovalView, ProjectState } from "@agileforge/events";
import type { WorkspaceHub } from "./hub.ts";
import { optionsOf } from "./questions.ts";
import { wireAgentId, wireMeetId } from "./wire.ts";

export class CommandError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface CommandReply {
  accepted: boolean;
  commandId: string;
  note?: string;
}

type Body = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const DOCS = ["prd", "ta", "design"] as const;
/** Options that say no; a plain "Decline" is one too. */
const NEGATIVE = /^(decline|reject|cancel|no|deny|stop)\b/i;

export async function execute(hub: WorkspaceHub, body: Body): Promise<CommandReply> {
  await hub.current();
  const note = await run(hub, body);
  hub.touch();
  return { accepted: true, commandId: crypto.randomUUID(), ...(note ? { note } : {}) };
}

async function run(hub: WorkspaceHub, body: Body): Promise<string | undefined> {
  const { state, overview } = hub.sources!;
  switch (str(body.type)) {
    case "sprint.start":
    case "phase.advance":
      if (!overview.started) {
        await hub.client.post(hub.path("start"));
        return "The team is starting.";
      }
      if (state.project.paused) {
        await hub.client.post(hub.path("resume"));
        return "The run resumed.";
      }
      throw new CommandError(409, "The team moves to the next stage by itself once its open decisions are answered.");
    case "prd.accept":
      return acceptDocuments(hub);
    case "agent.task.reassign":
      return reassign(hub, state, str(body.agentId), str(body.task));
    case "sme.directive.submit": {
      const text = str(body.directive);
      if (!text) throw new CommandError(400, "directive is required");
      const qid = str(body.questionId);
      return qid ? answerQuestion(hub, qid, text) : direct(hub, text);
    }
    case "debate.inject":
      return direct(hub, str(body.text));
    case "message.create":
      return direct(hub, str((body.message as Body | undefined)?.text));
    case "consensus.force":
      return direct(hub, "Settle this now: decide with the evidence you have and record what stays open.");
    default:
      throw new CommandError(400, `Unknown command type: ${String(body.type)}`);
  }
}

async function acceptDocuments(hub: WorkspaceHub): Promise<string> {
  const { state, artifacts } = hub.sources!;
  if (state.project.phase !== "sme_review") throw new CommandError(409, "The documents are not waiting for a review.");
  const approved = new Set(artifacts.filter((a) => a.status === "approved").map((a) => a.id));
  const ids = { prd: "art-prd", ta: "art-tech", design: "art-design" };
  for (const kind of DOCS)
    if (!approved.has(ids[kind])) await hub.client.post(hub.path(`documents/${kind}/review`), { action: "approve" });
  return "Documents accepted.";
}

/** A task id moves that task to the agent; any other text is an instruction the agent reads at its next step. */
async function reassign(hub: WorkspaceHub, state: ProjectState, agent: string, task: string): Promise<string> {
  const a = state.agents.find((x) => wireAgentId(x.id) === agent || x.id === agent);
  if (!a) throw new CommandError(404, `No agent ${agent}`);
  const known = state.tasks.find((t) => t.id === task.split(/\s/, 1)[0]);
  if (known) {
    await hub.client.post(hub.path(`tasks/${known.id}/reassign`), { agentId: a.id });
    return `${known.id} moved to ${a.displayName}.`;
  }
  await steer(hub, a.id, task);
  return `Sent to ${a.displayName}.`;
}

async function steer(hub: WorkspaceHub, agentId: string, text: string): Promise<void> {
  await hub.client.post(hub.path(`agents/${encodeURIComponent(agentId)}/message`), { text, followUp: false });
}

/** Says something to whoever is at work: the open meeting if there is one, else every agent with a running task. */
export async function direct(hub: WorkspaceHub, text: string): Promise<string> {
  if (!text) throw new CommandError(400, "text is required");
  const { state, feed } = hub.sources!;
  const ended = new Set(feed.of("meeting.ended").map((e) => e.payload.meetingId));
  const open = feed
    .of("meeting.started")
    .map((e) => e.payload.meetingId)
    .filter((id) => !ended.has(id))
    .at(-1);
  // Only the kickoff reads interjections between rounds; the other ceremonies are a single round.
  if (open === "kickoff" && feed.of("meeting.turn").some((t) => t.payload.meetingId === open)) {
    await hub.client.post(hub.path(`meetings/${open}/interject`), { text });
    return "The team reads this before its next round.";
  }
  const busy = state.tasks.filter((t) => t.stage === "working" && t.assignedAgentId).map((t) => t.assignedAgentId!);
  let sent = 0;
  for (const id of new Set(busy))
    await steer(hub, id, text).then(
      () => sent++,
      () => undefined,
    );
  if (!sent) throw new CommandError(409, "No meeting is open and no agent is working, so nobody would hear this now.");
  hub.note(open ? wireMeetId(open) : "team", text);
  return `Sent to ${sent} working agent${sent === 1 ? "" : "s"}.`;
}

export async function answerQuestion(hub: WorkspaceHub, qid: string, text: string): Promise<string> {
  if (qid.startsWith("team-")) {
    await hub.client.post(hub.path("team"), { action: "approve" });
    return "Team approved.";
  }
  if (qid.startsWith("docs-")) {
    if (/^approve/i.test(text)) return acceptDocuments(hub);
    return requestChanges(hub, text.replace(/^decline:?\s*/i, ""));
  }
  const a = hub.sources!.approvals.find((x) => x.id === qid);
  if (!a) throw new CommandError(404, "That question does not exist.");
  if (a.status !== "pending") throw new CommandError(409, "That question is no longer waiting for an answer.");
  await hub.client.post(hub.path(`approvals/${qid}`), decisionFor(a, text));
  return "Answer sent.";
}

/** `Label`, `Label: a reason`, or free text → the daemon's decision. */
export function decisionFor(a: ApprovalView, text: string): { decision: string; response: Body | null } {
  const custom = Array.isArray(a.payload.options);
  const options = optionsOf(a);
  const lower = text.toLowerCase();
  const option = options.find((o) => lower === o.label.toLowerCase() || lower.startsWith(`${o.label.toLowerCase()}: `));
  const reason = option ? text.slice(option.label.length + 2).trim() : "";
  const extra = reason ? { text: reason } : {};
  if (option && custom) {
    const no = NEGATIVE.test(option.id) || NEGATIVE.test(option.label);
    const decision = /^skip/i.test(option.id) ? "skipped" : no ? "rejected" : "approved";
    return { decision, response: { option: option.id, ...extra } };
  }
  if (option) return { decision: option.id === "approve" ? "approved" : "rejected", response: reason ? extra : null };
  if (NEGATIVE.test(text)) return { decision: "rejected", response: { text: text.replace(/^\w+:?\s*/, "") || text } };
  return { decision: "answered", response: { text } };
}

async function requestChanges(hub: WorkspaceHub, text: string): Promise<string> {
  if (!text) throw new CommandError(400, "Say what should change.");
  const doc = await hub.client.get<{ sections: string[] }>(hub.path("documents/prd"));
  const review = hub.path("documents/prd/review");
  await hub.client.post(review, { action: "comment", section: doc.sections[0] ?? "", text });
  await hub.client.post(review, { action: "request-changes", text });
  return "The authors will revise the documents.";
}
