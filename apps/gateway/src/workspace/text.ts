// Turns raw meeting turns into something a person can read: the kickoff brief and the chair's JSON clustering are
// machine inputs, a standup turn is one markdown document that holds everyone's update. Owner: apps/gateway.

export const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

interface Cluster {
  questions?: { id: string; question: string; options?: string[] }[];
  agreed?: string[];
}

/** The chair's clustering turn is raw JSON; null when `text` is not one. */
export function parseCluster(text: string): Cluster | null {
  if (!text.trimStart().startsWith("{")) return null;
  try {
    const v = JSON.parse(text) as Cluster;
    return Array.isArray(v.questions) ? v : null;
  } catch {
    return null;
  }
}

export function readableTurn(text: string, round: number): string {
  if (round === 0 && /^#+ Kickoff brief/.test(text)) {
    const problem = /## Problem statement\s+([\s\S]*?)(?=\n## |$)/.exec(text)?.[1]?.trim();
    return problem ? `Kickoff brief\n\n${clip(problem, 1200)}` : "Kickoff brief shared with the team.";
  }
  const cluster = parseCluster(text);
  if (cluster) {
    const agreed = cluster.agreed?.length ? `Already agreed: ${cluster.agreed.join("; ")}` : "";
    const open = cluster.questions?.length
      ? `Open questions:\n${cluster.questions.map((q) => `- ${q.question}`).join("\n")}`
      : "No open questions.";
    return [agreed, open].filter(Boolean).join("\n\n");
  }
  if (/^# Standup\b/.test(text)) {
    const said = parseStandup(text);
    if (said.length) return said.map((u) => `${u.name}: ${updateText(u).replace(/\n/g, ". ")}`).join("\n");
  }
  return readableRuling(text) ?? text.trim();
}

/** The judge's ruling is raw JSON too; its decisions also arrive one by one as `meeting.decision`. */
function readableRuling(text: string): string | null {
  if (!text.trimStart().startsWith("{")) return null;
  try {
    const v = JSON.parse(text) as { decisions?: { decision: string }[]; summary?: string };
    if (!Array.isArray(v.decisions)) return null;
    return v.summary?.trim() || v.decisions.map((d) => d.decision).join("\n");
  } catch {
    return null;
  }
}

export interface StandupUpdate {
  name: string;
  done: string[];
  doing: string[];
  blockers: string[];
}

/** Splits a rendered standup (`### Name` + Done / Doing / Blockers lists) into one update per person. */
export function parseStandup(text: string): StandupUpdate[] {
  const out: StandupUpdate[] = [];
  for (const block of text.split(/^### /m).slice(1)) {
    const name = block.split("\n", 1)[0]!.trim();
    const list = (title: string) => {
      const m = new RegExp(`\\*\\*${title}\\*\\*\\s*\\n([\\s\\S]*?)(?=\\n\\*\\*|$)`).exec(block);
      return (m?.[1] ?? "")
        .split("\n")
        .map((l) => l.replace(/^\s*-\s*/, "").trim())
        .filter((l) => l && !/^\(?none\)?\.?$/i.test(l));
    };
    out.push({ name, done: list("Done"), doing: list("Doing"), blockers: list("Blockers") });
  }
  return out;
}

export function updateText(u: StandupUpdate): string {
  const part = (label: string, items: string[]) => (items.length ? `${label}: ${items.join("; ")}` : "");
  return (
    [part("Done", u.done), part("Doing", u.doing), part("Blocked", u.blockers)].filter(Boolean).join("\n") ||
    "Nothing to report."
  );
}
