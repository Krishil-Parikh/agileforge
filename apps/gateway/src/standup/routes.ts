// HTTP for the Standup screen, under /workspace/{id}/standup (contract: apps/web/docs/backend-contract.md).
import { problem, sse } from "../http.ts";
import { answerQuestion, direct } from "../workspace/commands.ts";
import type { WorkspaceHub } from "../workspace/hub.ts";
import { type MeetingLog, meetingLogs } from "./events.ts";
import { buildView, meetingRow, transcript } from "./view.ts";

const RECORD = "live";

async function logs(hub: WorkspaceHub): Promise<MeetingLog[]> {
  await hub.current();
  return logsNow(hub);
}

function logsNow(hub: WorkspaceHub): MeetingLog[] {
  const { state, approvals } = hub.sources!;
  const seats = state.agents.map((a) => ({ id: a.id, name: a.displayName, role: a.role, skill: a.skills[0] ?? null }));
  return meetingLogs({ workspaceId: hub.projectId, story: hub.feed.story, approvals, seats });
}

export async function standupRoute(hub: WorkspaceHub, req: Request, path: string[], url: URL): Promise<Response> {
  const [head, id, action] = path;
  if (head === "control" && req.method === "POST") {
    const { mode } = (await req.json().catch(() => ({}))) as { mode?: string };
    if (mode !== "human" && mode !== "autopilot") return problem(400, "mode must be 'human' or 'autopilot'.");
    await hub.current();
    hub.autopilot = mode === "autopilot";
    hub.touch();
    const open = logsNow(hub).filter((l) => l.events.at(-1)?.event_type !== "meeting_ended");
    return Response.json({ mode, meetingsTold: open.length });
  }
  if (head !== "meetings") return problem(404, "Not found");
  const all = await logs(hub);
  if (!id)
    return Response.json({
      record: RECORD,
      records: [RECORD],
      autopilot: hub.autopilot,
      meetings: all.map((l) => meetingRow(l, hub.projectId, hub.autopilot)),
    });
  const log = all.find((l) => l.id === decodeURIComponent(id));
  if (!log) return problem(404, `No meeting ${id}`);
  const after = Math.max(
    0,
    Number(req.headers.get("last-event-id") ?? 0) || 0,
    Number(url.searchParams.get("after") ?? 0) || 0,
  );

  if (req.method === "POST") {
    const body = (await req.json().catch(() => ({}))) as { questionId?: string; answer?: string; text?: string };
    if (action === "answer") {
      if (!body.questionId || !body.answer?.trim())
        return problem(400, "questionId and a non-empty answer are needed.");
      await answerQuestion(hub, body.questionId, body.answer.trim());
      hub.touch();
      return Response.json({ accepted: true });
    }
    if (action === "direct") return Response.json({ accepted: true, note: await direct(hub, body.text?.trim() ?? "") });
    return problem(404, "Not found");
  }
  if (!action) {
    const at = url.searchParams.get("at");
    const { view, state } = buildView(log, { ...(at ? { at: Number(at) } : {}), autopilot: hub.autopilot });
    return Response.json({ view, lastSequence: state.last, record: RECORD });
  }
  if (action === "events") {
    const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit") ?? 500) || 500));
    const found = log.events.filter((e) => e.sequence_number > after);
    const page = found.slice(0, limit);
    const lastSequence = page.at(-1)?.sequence_number ?? after;
    return Response.json({ meetingId: log.id, events: page, more: found.length > page.length, lastSequence });
  }
  if (action === "transcript")
    return new Response(transcript(log), { headers: { "content-type": "text/plain; charset=utf-8" } });
  if (action === "stream") return stream(hub, log.id, after, req.signal);
  return problem(404, "Not found");
}

function stream(hub: WorkspaceHub, meetingId: string, after: number, signal: AbortSignal): Response {
  return sse(signal, (send, close) => {
    let last = after;
    const push = () => {
      const log = logsNow(hub).find((l) => l.id === meetingId);
      for (const e of log?.events ?? []) {
        if (e.sequence_number <= last) continue;
        last = e.sequence_number;
        send(`id: ${last}\ndata: ${JSON.stringify(e)}\n\n`);
      }
      if (log?.events.at(-1)?.event_type === "meeting_ended") {
        send("event: end\ndata: {}\n\n");
        close();
      }
    };
    const stop = hub.watch(push);
    push();
    return stop;
  });
}
