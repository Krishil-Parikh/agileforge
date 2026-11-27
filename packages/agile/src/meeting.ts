// Generic meeting engine (TA §15.1, §18; plan P8-09). Every ceremony (kickoff debate, sprint planning, standup,
// review, retro) is a sequence of rounds; a round is a set of turns; a turn is one participant answering one prompt.
// All turns of a meeting share one A2A `contextId` (for the kickoff: "kickoff"), are persisted by the host as A2A
// messages, and stream to the Meeting Room as `meeting.turn` events.
//
// The engine owns structure only. The host (orchestrator) owns I/O: which model speaks for a participant, where
// turns are stored, how events are emitted. That keeps `agile` free of llm/a2a/events imports (TA §6.3) and makes
// meetings replayable: on resume, already-recorded turns are returned from the host instead of being re-asked,
// so a crash mid-debate never pays for (or changes) a turn twice.
import type { z } from "zod";

export interface Participant {
  id: string;
  role: string;
  displayName: string;
  /** Lane from the roster assignment (TA §14.3); woven into proposal prompts. */
  lane?: string;
  /** LLM profile the host routes this participant to (dev, architect, judge, cheap…). */
  modelProfile: string;
  /** Role body + meeting mode fragment (cache-stable per participant). */
  system: string;
}

export interface Turn {
  /** Stable key: `<round>/<question|->/<speaker>` — replay matches on it. */
  key: string;
  round: number;
  speaker: string;
  question?: string;
  stance?: string;
  text: string;
  evidence: string[];
  /** Citations that did not resolve to anything real (dropped from `evidence`). */
  unverified?: string[];
  ts: number;
}

export type MeetingEvent =
  | { type: "meeting.started"; payload: { meetingId: string; kind: string; participants: string[] } }
  | {
      type: "meeting.turn";
      agentId: string;
      payload: {
        meetingId: string;
        round: number;
        question?: string;
        stance?: string;
        text: string;
        evidence?: string[];
      };
    }
  | {
      type: "meeting.decision";
      payload: { meetingId: string; question: string; decision: string; confidence: number; rationale: string };
    }
  | { type: "meeting.deadlock"; payload: { meetingId: string; question: string; options: string[] } }
  | { type: "meeting.ended"; payload: { meetingId: string; summaryPath?: string } };

export interface SpeakRequest {
  prompt: string;
  purpose: string;
  maxOutputTokens?: number;
  temperature?: number;
}

export interface MeetingHost {
  /** Free-text answer from a participant's model. */
  speak(p: Participant, req: SpeakRequest): Promise<string>;
  /** Schema-validated answer (judge decisions, chair clustering). */
  structured<S extends z.ZodTypeAny>(p: Participant, req: SpeakRequest, schema: S): Promise<z.infer<S>>;
  /** Persist a turn (A2A message under the meeting's contextId) and emit `meeting.turn`. */
  record(meetingId: string, contextId: string, turn: Turn): void;
  /** Turns already recorded for this meeting (resume). */
  recorded(meetingId: string): Turn[];
  emit(ev: MeetingEvent): void;
  /** SME interjections queued from the Meeting Room since the last call (drained). */
  interjections?(meetingId: string): string[];
  /**
   * Does a citation (`file:x`, `doc:y`, …) point at something that exists? Unresolvable ones are not evidence — a
   * model inventing `doc:architecture.md` must not satisfy "evidence required". Omitted = every citation counts.
   */
  verifyEvidence?(ref: string): boolean;
  signal?: AbortSignal;
}

export interface MeetingSpec {
  id: string;
  kind: string;
  contextId: string;
  chair: Participant;
  participants: Participant[];
}

/** Evidence references cited in a turn (TA §15.1: file, graph node, dataset profile, constraint, doc, memory). */
export const EVIDENCE_RE = /\b(file|graph|dataset|constraint|doc|memory):([^\s,;)\]`"']+)/g;
export function extractEvidence(text: string): string[] {
  return [...new Set([...text.matchAll(EVIDENCE_RE)].map((m) => `${m[1]}:${m[2]!.replace(/[.:]+$/, "")}`))];
}

/**
 * First explicit stance line, normalised: "Position: B" → "B", "- **Stance:** option-2" → "2",
 * "I maintain my position: **Option 1: Vanilla JS**" → "1", "Position: Vanilla JS + plain HTML because…" → the phrase.
 * Live run: models write "I maintain my position: …" and "**Position:** The …"; a first-word token missed the first
 * and turned the second into "The", so no critique round could ever converge.
 */
export function extractStance(text: string): string | undefined {
  const m =
    /^[ \t]*[-*]?[ \t]*\**[ \t]*(?:(?:i[ \t]+(?:maintain|keep|hold|stand[ \t]+by)[ \t]+)?(?:my[ \t]+)?(?:position|stance|choice|vote)|i[ \t]+(?:choose|pick|vote[ \t]+for))\**[ \t]*[:=-]?[ \t]*(.+)$/im.exec(
      text,
    );
  if (!m) return undefined;
  // citations are evidence, not part of the stance ("Position: postgres file:db/pg.sql")
  const raw = m[1]!
    .replace(/[*`_]/g, "")
    .replace(/\b(?:file|doc|dataset|memory|graph|constraint|url):\S+/gi, "")
    .trim();
  const opt = /^(?:option|choice)?[ \t#-]*(\d+)(?![\d.,]\d)/i.exec(raw);
  if (opt) return opt[1];
  const phrase = raw.split(/\s+(?:because|since|as|—|--)\s+|[.;:(]\s|[.;]$/i)[0]!.trim();
  return phrase ? phrase.slice(0, 80) : undefined;
}

export class MeetingAborted extends Error {}

export class Meeting {
  readonly turns: Turn[] = [];
  private replay = new Map<string, Turn>();
  private started = false;

  constructor(
    readonly host: MeetingHost,
    readonly spec: MeetingSpec,
  ) {
    for (const t of host.recorded(spec.id)) this.replay.set(t.key, t);
  }

  get id(): string {
    return this.spec.id;
  }

  get everyone(): Participant[] {
    return [this.spec.chair, ...this.spec.participants];
  }

  participant(id: string): Participant {
    const p = this.everyone.find((x) => x.id === id);
    if (!p) throw new Error(`not a participant: ${id}`);
    return p;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    if (this.replay.size) {
      for (const t of [...this.replay.values()].sort((a, b) => a.ts - b.ts)) this.turns.push(t);
      return; // resumed: meeting.started was emitted by the first run
    }
    this.host.emit({
      type: "meeting.started",
      payload: { meetingId: this.id, kind: this.spec.kind, participants: this.everyone.map((p) => p.id) },
    });
  }

  private check(): void {
    if (this.host.signal?.aborted) throw new MeetingAborted("meeting aborted");
  }

  /** One participant answers one prompt. Replayed from the store when it was already recorded. */
  async turn(
    speaker: Participant,
    prompt: string,
    o: { round: number; question?: string; purpose: string; maxOutputTokens?: number; record?: boolean },
  ): Promise<Turn> {
    this.start();
    const key = `${o.round}/${o.question ?? "-"}/${speaker.id}`;
    const prev = this.replay.get(key);
    if (prev) return prev;
    this.check();
    const text = (
      await this.host.speak(speaker, {
        prompt,
        purpose: o.purpose,
        ...(o.maxOutputTokens ? { maxOutputTokens: o.maxOutputTokens } : {}),
      })
    ).trim();
    const stance = extractStance(text);
    const t: Turn = {
      key,
      round: o.round,
      speaker: speaker.id,
      ...(o.question ? { question: o.question } : {}),
      ...(stance ? { stance } : {}),
      text,
      ...this.checkEvidence(text),
      ts: Date.now(),
    };
    if (o.record !== false) this.add(t);
    return t;
  }

  /** Split a turn's citations into verified evidence and unverified refs (see MeetingHost.verifyEvidence). */
  checkEvidence(text: string): { evidence: string[]; unverified?: string[] } {
    const all = extractEvidence(text);
    const verify = this.host.verifyEvidence?.bind(this.host);
    if (!verify) return { evidence: all };
    const evidence = all.filter((r) => verify(r));
    const unverified = all.filter((r) => !evidence.includes(r));
    return { evidence, ...(unverified.length ? { unverified } : {}) };
  }

  /** Records an externally produced turn (chair summaries, SME interjections, judge decisions as text). */
  add(t: Turn): void {
    if (this.replay.has(t.key) && this.turns.some((x) => x.key === t.key)) return;
    this.replay.set(t.key, t);
    this.turns.push(t);
    this.host.record(this.id, this.spec.contextId, t);
  }

  /**
   * A round where every listed participant answers. `independent` rounds run in parallel and each prompt is built
   * without other answers of the same round (round 1 "no peeking"); dependent rounds run in order and each prompt
   * sees the answers so far.
   */
  async round(
    who: Participant[],
    o: {
      round: number;
      question?: string;
      purpose: string;
      independent?: boolean;
      maxOutputTokens?: number;
      prompt: (p: Participant, earlier: Turn[]) => string;
    },
  ): Promise<Turn[]> {
    this.start();
    const base = {
      round: o.round,
      purpose: o.purpose,
      ...(o.question ? { question: o.question } : {}),
      ...(o.maxOutputTokens ? { maxOutputTokens: o.maxOutputTokens } : {}),
    };
    if (o.independent) return Promise.all(who.map((p) => this.turn(p, o.prompt(p, []), base)));
    const out: Turn[] = [];
    for (const p of who) out.push(await this.turn(p, o.prompt(p, out), base));
    return out;
  }

  /** SME interjections become turns by "sme" so every later prompt that renders the transcript sees them. */
  drainInterjections(round: number): Turn[] {
    const texts = this.host.interjections?.(this.id) ?? [];
    return texts.map((text, i) => {
      const t: Turn = {
        key: `${round}/sme/${Date.now()}-${i}`,
        round,
        speaker: "sme",
        text,
        ...this.checkEvidence(text),
        ts: Date.now(),
      };
      this.add(t);
      return t;
    });
  }

  decision(question: string, decision: string, confidence: number, rationale: string): void {
    this.host.emit({
      type: "meeting.decision",
      payload: { meetingId: this.id, question, decision, confidence, rationale },
    });
  }

  deadlock(question: string, options: string[]): void {
    this.host.emit({ type: "meeting.deadlock", payload: { meetingId: this.id, question, options } });
  }

  end(summaryPath?: string): void {
    this.host.emit({ type: "meeting.ended", payload: { meetingId: this.id, ...(summaryPath ? { summaryPath } : {}) } });
  }

  /** Plain-text transcript of selected turns, for prompts (names instead of ids). */
  render(turns: Turn[] = this.turns): string {
    const name = (id: string) =>
      id === "sme" ? "SME (human)" : (this.everyone.find((p) => p.id === id)?.displayName ?? id);
    return turns
      .map((t) => `### ${name(t.speaker)}${t.stance ? ` — position ${t.stance}` : ""}\n${t.text}`)
      .join("\n\n");
  }
}
