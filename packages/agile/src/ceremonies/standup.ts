// Standup ceremony (plan P9-10; TA §16.7): short and structured, not a chat. One round; every agent answers
// the three-question schema (or `no_update` when nothing changed since the last standup), the chair writes the
// `standups/standup-M.md` summary, and the runner takes the standup_complete checkpoint (P9-12). Triggered
// every k merged tasks, every t minutes, or on demand (standupDue). The meeting runs under contextId
// `standup-N-M` so turns persist as an A2A thread like the kickoff (P8-09).
import { z } from "zod";
import type { Meeting, MeetingSpec, Participant } from "../meeting.ts";

export const STANDUP_EVERY_MERGES = 3;
export const STANDUP_EVERY_MINUTES = 90;

export const StandupItem = z.object({
  done: z.array(z.string()).default([]),
  doing: z.array(z.string()).default([]),
  blockers: z.array(z.string()).default([]),
  no_update: z.boolean().default(false),
});
export type StandupItemT = z.infer<typeof StandupItem>;

export interface StandupResult {
  id: string;
  contextId: string;
  sprint: number;
  number: number;
  items: Record<string, StandupItemT>;
  path: string;
  summary: string;
}

/** Trigger rule (§16.7): every k merges or older than t minutes; manual forces. */
export function standupDue(
  last: { at: number; merges: number } | null,
  now: { at: number; merges: number },
  o: { everyMerges?: number; everyMinutes?: number } = {},
): "manual" | "count" | "interval" | null {
  const k = o.everyMerges ?? STANDUP_EVERY_MERGES;
  const t = o.everyMinutes ?? STANDUP_EVERY_MINUTES;
  if (!last) return "interval";
  if (now.merges - last.merges >= k) return "count";
  if (now.at - last.at >= t * 60_000) return "interval";
  return null;
}

export const standupContextId = (sprint: number, n: number): string => `standup-${sprint}-${n}`;

function renderStandupMd(
  sprint: number,
  n: number,
  at: string,
  items: Record<string, StandupItemT>,
  speakers: Participant[],
): string {
  const name = (id: string) => speakers.find((s) => s.id === id)?.displayName ?? id;
  const rows = Object.entries(items).map(([id, x]) => {
    if (x.no_update) return `### ${name(id)}\nno_update`;
    const sec = (title: string, list: string[]): string =>
      list.length ? `**${title}**\n${list.map((l) => `- ${l}`).join("\n")}` : `**${title}**\n- (none)`;
    return `### ${name(id)}\n${sec("Done", x.done)}\n\n${sec("Doing", x.doing)}\n\n${sec("Blockers", x.blockers)}`;
  });
  return `# Standup — sprint ${sprint} · #${n}\n\n_${at}_\n\n${rows.join("\n\n")}\n`;
}

/**
 * Runs the standup round over an already-built Meeting (chair + participants from the roster). `host.structured`
 * drives each agent's answer; the chair then renders the summary. `write(path, content)` stores the markdown.
 */
export async function runStandup(
  m: Meeting,
  o: {
    sprint: number;
    number: number;
    mergedSince: string[];
    lastStandup?: string;
    /** This participant's own work (assigned tasks and their stages): what the answer must be grounded in. */
    mine?: (participantId: string) => string;
    write: (path: string, content: string) => void;
    render: (name: string, vars: Record<string, string>) => string;
    now?: string;
  },
): Promise<StandupResult> {
  const contextId = standupContextId(o.sprint, o.number);
  m.start();
  const items: Record<string, StandupItemT> = {};
  for (const p of m.spec.participants) {
    const prompt = o.render("standup", {
      sprint: String(o.sprint),
      number: String(o.number),
      "agent.role": p.role,
      merged: o.mergedSince.join("\n") || "(nothing since the last standup)",
      last: o.lastStandup ?? "(first standup)",
      // Live run: with no context of their own, agents invented work ("verifying the data ingestion pipeline
      // against /docs/schema-v2.json") in a project that has neither.
      mine: o.mine?.(p.id) || "(no tasks assigned to you)",
    });
    items[p.id] = await m.host.structured(p, { prompt, purpose: "standup" }, StandupItem);
  }
  const at = o.now ?? new Date().toISOString();
  const summary = renderStandupMd(o.sprint, o.number, at, items, m.everyone);
  const path = `.team-memory/sprints/sprint-${String(o.sprint).padStart(2, "0")}/standups/standup-${o.number}.md`;
  o.write(path, summary);
  m.add({
    key: `1/summary/${m.spec.chair.id}`,
    round: 1,
    speaker: m.spec.chair.id,
    text: summary,
    evidence: [`doc:standup-${o.number}`],
    ts: Date.now(),
  });
  m.end(path);
  return { id: `standup-${o.number}`, contextId, sprint: o.sprint, number: o.number, items, path, summary };
}

/** Build the meeting spec for a standup from roster seats (SM chairs; all active seats speak). */
export function standupSpec(id: string, chair: Participant, participants: Participant[]): MeetingSpec {
  return { id, kind: "standup", contextId: id, chair, participants };
}
