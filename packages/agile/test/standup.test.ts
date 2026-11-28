// Standup ceremony (P9-10): structured answers, no_update, chair summary markdown, trigger rules.
import { expect, test } from "bun:test";
import type { z } from "zod";
import {
  Meeting,
  type MeetingEvent,
  type MeetingHost,
  type Participant,
  runStandup,
  type SpeakRequest,
  STANDUP_EVERY_MERGES,
  standupContextId,
  standupDue,
  standupSpec,
  type Turn,
} from "../src/index.ts";

const p = (id: string, role: string): Participant => ({
  id,
  role,
  displayName: id.toUpperCase(),
  modelProfile: "dev",
  system: "",
});

class StandHost implements MeetingHost {
  events: MeetingEvent[] = [];
  turns: Turn[] = [];
  files = new Map<string, string>();
  answers: Record<string, object> = {};
  async speak(pr: Participant, _r: SpeakRequest): Promise<string> {
    return `spoke ${pr.id}`;
  }
  async structured<S extends z.ZodTypeAny>(pr: Participant, _r: SpeakRequest, _s: S): Promise<z.infer<S>> {
    return this.answers[pr.id] as z.infer<S>;
  }
  record(_m: string, _c: string, t: Turn): void {
    this.turns.push(t);
  }
  recorded(): Turn[] {
    return this.turns;
  }
  emit(e: MeetingEvent): void {
    this.events.push(e);
  }
}

const MIN = 60_000;

test("standupDue: count (k merges), interval (t min), first run, and not-yet", () => {
  const now = { at: 10 * STANDUP_EVERY_MERGES * MIN, merges: 10 };
  expect(standupDue(null, now)).toBe("interval");
  expect(standupDue({ at: now.at - MIN, merges: now.merges - STANDUP_EVERY_MERGES }, now)).toBe("count");
  expect(standupDue({ at: now.at - 90 * MIN, merges: now.merges }, now)).toBe("interval");
  expect(standupDue({ at: now.at - MIN, merges: now.merges - 1 }, now)).toBeNull();
  expect(standupDue({ at: now.at - MIN, merges: now.merges - 1 }, now, { everyMerges: 1 })).toBe("count");
});

test("standupContextId and standupSpec", () => {
  expect(standupContextId(2, 5)).toBe("standup-2-5");
  const spec = standupSpec("standup-2-5", p("sm", "scrum_master"), [p("dev-1", "developer")]);
  expect([spec.contextId, spec.kind, spec.participants.length]).toEqual(["standup-2-5", "standup", 1]);
});

test("runStandup: three-field items, no_update respected, chair summary written to the sprint folder", async () => {
  const host = new StandHost();
  host.answers = {
    "dev-1": { done: ["T-001 merged"], doing: ["T-002 pagination"], blockers: [], no_update: false },
    "qa-1": { done: [], doing: [], blockers: [], no_update: true },
  };
  const m = new Meeting(
    host,
    standupSpec("standup-1-2", p("sm", "scrum_master"), [p("dev-1", "developer"), p("qa-1", "qa")]),
  );
  const files = new Map<string, string>();
  const r = await runStandup(m, {
    sprint: 1,
    number: 2,
    mergedSince: ["T-001 orders api"],
    write: (path, c) => files.set(path, c),
    render: (name, v) => `${name}:${v.sprint}/${v.number}/${v["agent.role"]}`,
    now: "2026-11-25T09:00:00Z",
  });
  expect(r.path).toBe(".team-memory/sprints/sprint-01/standups/standup-2.md");
  expect(files.get(r.path)).toBe(r.summary);
  expect(r.summary).toContain("# Standup — sprint 1 · #2");
  expect(r.summary).toContain("DEV-1");
  expect(r.summary).toContain("- T-002 pagination");
  expect(r.summary).toContain("QA-1\nno_update");
  expect(host.turns.some((t) => t.key === `1/summary/sm`)).toBe(true);
  expect(host.events.some((e) => e.type === "meeting.started")).toBe(true);
  expect(host.events.some((e) => e.type === "meeting.ended" && e.payload.summaryPath === r.path)).toBe(true);
});

test("each participant's prompt carries its own tasks and the last standup (live run: invented work)", async () => {
  const host = new StandHost();
  const seen = new Map<string, string>();
  const orig = host.structured.bind(host);
  host.structured = (async (pp: { id: string }, req: { prompt: string }, schema: unknown) => {
    seen.set(pp.id, req.prompt);
    return orig(pp as never, req as never, schema as never);
  }) as typeof host.structured;
  host.answers = {
    "dev-1": { done: [], doing: ["T-801"], blockers: [], no_update: false },
    "qa-1": { done: [], doing: [], blockers: [], no_update: true },
  };
  const m = new Meeting(
    host,
    standupSpec("standup-5-4", p("sm", "scrum_master"), [p("dev-1", "developer"), p("qa-1", "qa")]),
  );
  await runStandup(m, {
    sprint: 5,
    number: 4,
    mergedSince: [],
    lastStandup: "# Standup 3",
    mine: (id) => (id === "dev-1" ? "T-801 Close gap REQ-008 (working)" : ""),
    write: () => {},
    render: (_n, v) => `mine=${v.mine} | last=${v.last}`,
  });
  expect(seen.get("dev-1")).toBe("mine=T-801 Close gap REQ-008 (working) | last=# Standup 3");
  expect(seen.get("qa-1")).toContain("mine=(no tasks assigned to you)");
});
