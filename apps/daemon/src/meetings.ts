// Meeting room API (plan P8-20 support; DESIGN §6.6): read a meeting's persisted turns and queue SME
// interjections. Turns live as one A2A thread per meeting (task id `mtg-<meetingId>`, written by
// RuntimeMeetingHost); the kickoff runner drains the interject queue between rounds. Owner: apps/daemon.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { NotFoundError } from "@agileforge/shared";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

export interface MeetingTurn {
  key: string;
  round: number;
  speaker: string;
  question?: string;
  stance?: string;
  text: string;
  evidence: string[];
  ts: number;
}

export interface MeetingDeps {
  getRt: (id: string) => import("@agileforge/orchestrator").ProjectRuntime;
}

export function meetingRoutes(r: HttpRouter, deps: MeetingDeps): void {
  const thread = (rt: ReturnType<MeetingDeps["getRt"]>, mid: string): MeetingTurn[] | null => {
    const row = rt.repos.a2aTasks.get(`mtg-${mid}`);
    if (!row) return null;
    try {
      return JSON.parse(row.messages_json) as MeetingTurn[];
    } catch {
      return [];
    }
  };

  r.get("/projects/:id/meetings", (_req, p) => {
    const rt = deps.getRt(p.id!);
    const out = rt.repos.meetings.where({ project_id: rt.id }).map((m) => ({
      id: m.id,
      kind: m.kind,
      status: m.status,
      startedAt: m.started_at,
      endedAt: m.ended_at,
      turns: thread(rt, m.id)?.length ?? 0,
    }));
    // The kickoff thread can exist before any meetings row is written; surface it anyway.
    const kTurns = thread(rt, "kickoff");
    if (kTurns && !out.some((m) => m.id === "kickoff"))
      out.unshift({
        id: "kickoff",
        kind: "kickoff",
        status: "running",
        startedAt: 0,
        endedAt: null,
        turns: kTurns.length,
      });
    return json(out);
  });

  r.get("/projects/:id/meetings/:mid", (_req, p) => {
    const rt = deps.getRt(p.id!);
    const turns = thread(rt, p.mid!);
    if (!turns) throw new NotFoundError("meeting", p.mid!);
    const row = rt.repos.meetings.get(p.mid!);
    return json({
      id: p.mid,
      ...(row ? { kind: row.kind, status: row.status } : { kind: "kickoff", status: "running" }),
      turns,
      participants: [...new Set(turns.map((x) => x.speaker))],
    });
  });

  r.post("/projects/:id/meetings/:mid/interject", async (req, p) => {
    const rt = deps.getRt(p.id!);
    const body = (await req.json().catch(() => ({}))) as { text?: string };
    const text = String(body.text ?? "").trim();
    if (!text) throw new NotFoundError("interjection text", "");
    if (!thread(rt, p.mid!)) throw new NotFoundError("meeting", p.mid!);
    const file = join(rt.project.repo_path, ".team-memory", "meetings", `${p.mid}.interject`);
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${text}\n`, "utf8");
    return json({ queued: true }, 202);
  });
}
