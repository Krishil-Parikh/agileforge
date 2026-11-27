// Kickoff phase runner (plan P8-18; TA §15.1): roster seats → meeting participants, an LLM-backed MeetingHost
// persisted as an A2A message thread (contextId "kickoff"), the P8-10 debate + P8-11 judge, debate_deadlock
// approvals for low-confidence questions, and the P8-12 ADR writer. Idempotent: every turn/cluster/ruling has a
// stable key, so a crash mid-debate resumes without paying for (or changing) a turn twice.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyDeadlockPicks,
  CHECKPOINT_POST_KICKOFF,
  type DebateResult,
  type JudgedDecision,
  Meeting,
  type MeetingEvent,
  type MeetingHost,
  type MeetingSpec,
  type Participant,
  runJudge,
  runKickoffDebate,
  type SpeakRequest,
  type Turn,
  writeKickoffDecisions,
} from "@agileforge/agile";
import type { LLMClient, Profile } from "@agileforge/llm";
import type { z } from "zod";
import { requestApproval, waitForApproval } from "./approvals.ts";
import { ceremony, meetingMode } from "./ceremony.ts";
import { evidenceVerifier } from "./evidence.ts";
import type { ProjectRuntime } from "./hub.ts";
import { ingestReport, vaultDir } from "./ingesting.ts";
import type { PhaseOutcome, PhaseRunner } from "./lifecycle.ts";
import type { Roster } from "./roster.ts";
import { applyEdits, readProjectInput, type TeamProposal, writeProjectInput } from "./team.ts";

export interface KickoffOptions {
  llm: LLMClient;
  minConfidence?: number;
}

const ROLE_LABEL: Record<string, string> = {
  scrum_master: "Scrum Master (chair)",
  architect: "Architect",
  developer: "Developer",
  qa: "QA Engineer",
  verifier: "Verifier",
};

export function seatParticipant(
  seat: { id: string; role: string; displayName: string; modelProfile: string; lane: string | null },
  projectName: string,
): Participant {
  return {
    id: seat.id,
    role: seat.role,
    displayName: seat.displayName,
    lane: seat.lane ?? undefined,
    modelProfile: seat.modelProfile,
    system:
      `You are ${seat.displayName}, the ${(ROLE_LABEL[seat.role] ?? seat.role).toLowerCase()} of project ${projectName}. ` +
      meetingMode(),
  };
}

/** Turns stream to events and persist as one A2A thread; interjections drain from the Meeting Room queue file. */
export class RuntimeMeetingHost implements MeetingHost {
  constructor(
    readonly rt: ProjectRuntime,
    readonly meetingId: string,
    readonly contextId: string,
    readonly llm: LLMClient,
    public signal?: AbortSignal,
  ) {}

  private verifier: ((ref: string) => boolean) | null = null;
  /** Citations must resolve to something in this project (see evidence.ts). */
  verifyEvidence(ref: string): boolean {
    if (!this.verifier) {
      const wiz = readProjectInput<{ documents?: string[]; datasets?: string[] }>(this.rt, "wizard", {});
      this.verifier = evidenceVerifier({
        repo: this.rt.project.repo_path,
        documents: wiz.documents ?? [],
        datasets: wiz.datasets ?? [],
        vault: vaultDir(this.rt),
        graphFile: join(vaultDir(this.rt), "graph", "graph.json"),
      });
    }
    return this.verifier(ref);
  }

  private taskId(): string {
    return `mtg-${this.meetingId}`;
  }

  private thread(): Turn[] {
    const row = this.rt.repos.a2aTasks.get(this.taskId());
    if (!row) return [];
    try {
      return JSON.parse(row.messages_json) as Turn[];
    } catch {
      return [];
    }
  }

  private req(p: Participant, r: SpeakRequest) {
    return {
      profile: p.modelProfile as Profile,
      messages: [
        { role: "system" as const, content: [{ type: "text" as const, text: p.system }] },
        { role: "user" as const, content: [{ type: "text" as const, text: r.prompt }] },
      ],
      ...(r.maxOutputTokens ? { maxOutputTokens: r.maxOutputTokens } : {}),
      ...(r.temperature !== undefined ? { temperature: r.temperature } : {}),
      attribution: { projectId: this.rt.id, agentId: p.id, purpose: r.purpose },
      ...(this.signal ? { signal: this.signal } : {}),
    };
  }

  async speak(p: Participant, req: SpeakRequest): Promise<string> {
    const r = await this.llm.complete(this.req(p, req));
    return r.message.content
      .filter((c) => c.type === "text")
      .map((c) => (c.type === "text" ? c.text : ""))
      .join("");
  }

  async structured<S extends z.ZodTypeAny>(p: Participant, req: SpeakRequest, schema: S): Promise<z.infer<S>> {
    const r = await this.llm.structured(this.req(p, req), schema);
    return r.value;
  }

  record(meetingId: string, contextId: string, turn: Turn): void {
    this.rt.tx(() => {
      const existing = this.rt.repos.a2aTasks.get(`mtg-${meetingId}`);
      const now = Date.now();
      if (existing) {
        this.rt.repos.a2aTasks.update(existing.task_id, {
          messages_json: JSON.stringify([...this.thread(), turn]),
          updated_at: now,
        });
      } else {
        this.rt.repos.a2aTasks.insert({
          task_id: `mtg-${meetingId}`,
          project_id: this.rt.id,
          context_id: contextId,
          sender: "orchestrator",
          receiver: "meeting-room",
          state: "working",
          messages_json: JSON.stringify([turn]),
          artifacts_json: "[]",
          reference_task_ids_json: "[]",
          created_at: now,
          updated_at: now,
        });
      }
      this.rt.emit({
        type: "meeting.turn",
        agentId: turn.speaker,
        payload: {
          meetingId,
          round: turn.round,
          ...(turn.question ? { question: turn.question } : {}),
          ...(turn.stance ? { stance: turn.stance } : {}),
          text: turn.text,
          ...(turn.evidence.length ? { evidence: turn.evidence } : {}),
          ...(turn.unverified?.length ? { unverified: turn.unverified } : {}),
        },
      });
    });
  }

  recorded(): Turn[] {
    return this.thread();
  }

  emit(ev: MeetingEvent): void {
    this.rt.tx(() => {
      switch (ev.type) {
        case "meeting.started":
          this.rt.emit({ type: "meeting.started", payload: ev.payload });
          break;
        case "meeting.turn":
          this.rt.emit({ type: "meeting.turn", agentId: ev.agentId, payload: ev.payload });
          break;
        case "meeting.decision":
          this.rt.emit({ type: "meeting.decision", payload: ev.payload });
          break;
        case "meeting.deadlock":
          this.rt.emit({ type: "meeting.deadlock", payload: ev.payload });
          break;
        case "meeting.ended":
          this.rt.emit({ type: "meeting.ended", payload: ev.payload });
          break;
      }
    });
  }

  interjections(): string[] {
    const file = join(vaultDir(this.rt), "meetings", `${this.meetingId}.interject`);
    try {
      const text = readFileSync(file, "utf8");
      writeFileSync(file, "", "utf8");
      return text.split("\n").filter((l) => l.trim());
    } catch {
      return [];
    }
  }
}

export function kickoffRunner(opts: KickoffOptions): PhaseRunner {
  return {
    phase: "kickoff",
    async run({ rt, signal }): Promise<PhaseOutcome> {
      const proposal = readProjectInput<TeamProposal | null>(rt, "team_proposal", null);
      const roster: Roster | null = proposal ? applyEdits(proposal.roster, proposal.edits) : null;
      if (!roster) return { detail: "no roster yet (team_forming did not complete)" };
      const wiz = readProjectInput<{ constraints?: string }>(rt, "wizard", {});
      const report = ingestReport(rt);
      const chairSeat = roster.seats.find((s) => s.role === "scrum_master") ?? roster.seats[0]!;
      const debaters = roster.seats.filter((s) => s.role === "architect" || s.role === "developer");
      const spec: MeetingSpec = {
        id: "kickoff",
        kind: "kickoff",
        contextId: "kickoff",
        chair: seatParticipant(chairSeat, rt.project.name),
        participants: debaters.map((s) => seatParticipant(s, rt.project.name)),
      };
      const host = new RuntimeMeetingHost(rt, "kickoff", "kickoff", opts.llm, signal);
      const m = new Meeting(host, spec);
      const judge: Participant = {
        id: "judge",
        role: "judge",
        displayName: "Judge",
        modelProfile: "judge",
        system: `You judge the kickoff debate of project ${rt.project.name}; you did not take part. ${meetingMode()}`,
      };

      let hot = "";
      try {
        hot = readFileSync(join(vaultDir(rt), "hot.md"), "utf8").slice(0, 4000);
      } catch {}
      const input = {
        projectName: rt.project.name,
        problem: rt.project.problem_statement,
        constraints: wiz.constraints || "(none stated)",
        ingestSummary: report
          ? `graph: ${report.graph.nodes} nodes / ${report.graph.edges} edges over ${report.graph.files} files; datasets: ${report.datasets.map((d) => d.name).join(", ") || "none"}; stack: ${report.stack.tags.join(", ") || "?"}`
          : "ingestion report unavailable",
        memoryPack: hot || "(no hot facts yet)",
        roster: roster.seats.map((s) => `${s.displayName} (${s.role}${s.lane ? `, ${s.lane}` : ""})`).join("\n"),
        render: ceremony,
      };

      const debate: DebateResult = await runKickoffDebate(m, input);
      const outcome = await runJudge(m, judge, input, debate, {
        ...(opts.minConfidence !== undefined ? { minConfidence: opts.minConfidence } : {}),
      });
      const picks: Record<string, string> = {};
      for (const dl of outcome.deadlocked) {
        const row = requestApproval(rt, {
          kind: "debate_deadlock",
          title: `Deadlock: ${dl.question}`,
          payload: {
            why: "The judge could not decide with the evidence given.",
            options: dl.options.map((o) => ({ id: o, label: o })),
            dedupeKey: `kickoff:${dl.questionId}`,
          },
          agentId: null,
        });
        const decision = await waitForApproval(rt, row.id, signal);
        const resp = decision.response as { option?: string; choice?: string } | null;
        picks[dl.questionId] = String(resp?.option ?? resp?.choice ?? dl.options[0]);
      }
      const resolved: JudgedDecision[] = Object.keys(picks).length ? applyDeadlockPicks(m, picks, debate) : [];
      // Deadlocked questions get exactly one ADR: the SME pick supersedes the low-confidence ruling.
      const rulings = [...outcome.ruling.filter((d) => !(d.questionId in picks)), ...resolved];

      const paths = writeKickoffDecisions(
        {
          write: (path, content) => {
            const to = join(rt.project.repo_path, path);
            mkdirSync(join(to, ".."), { recursive: true });
            writeFileSync(to, content, "utf8");
          },
          checkpoint: (kind, payload) => {
            if (kind === CHECKPOINT_POST_KICKOFF) writeProjectInput(rt, "kickoff_ruling", payload);
          },
        },
        debate,
        rulings,
        { projectName: rt.project.name, meetingId: "kickoff", now: new Date().toISOString() },
      );
      m.end(paths[0]);
      return { next: "docs_draft", detail: `${debate.questions.length} questions, ${rulings.length} decisions` };
    },
  };
}
