// Shell-level states (DESIGN §7.5; plan P12-12), applied around every screen by AppShell so no screen can forget them:
// loading → skeleton rows; daemon disconnected → OFFLINE badge + "reconnecting…" over the frozen last state;
// empty → one line saying why plus the key that fixes it (EMPTY_COPY, one entry per project screen).
export type ShellState = "ready" | "loading" | "offline";

export function shellState(o: { projectId: string | null; hasSnapshot: boolean; online: boolean }): ShellState {
  if (!o.online) return "offline";
  if (o.projectId && !o.hasSnapshot) return "loading";
  return "ready";
}

/** Muted placeholder rows of varying width (the §7.5 skeleton). */
export function skeletonRows(n: number, width: number): string[] {
  const w = Math.max(8, width);
  return Array.from({ length: n }, (_, i) => "░".repeat(Math.max(4, Math.floor(w * (0.35 + ((i * 37) % 50) / 100)))));
}

/** Why a screen is empty and the key that fixes it. */
export const EMPTY_COPY: Record<string, { why: string; hint: string }> = {
  mission: { why: "No activity yet — the team starts at kickoff.", hint: "/kickoff to begin" },
  agents: { why: "No agents yet — the roster is hired at kickoff.", hint: "T Roster" },
  agent_detail: { why: "No agent selected.", hint: "2 Agents, then Enter" },
  meetings: { why: "No meetings yet — kickoff is the first one.", hint: "/kickoff" },
  meeting_room: { why: "No meeting is running.", hint: "3 Meetings" },
  roster: { why: "No team yet — hiring happens at kickoff.", hint: "/kickoff" },
  board: { why: "No tasks yet — sprint planning starts after docs approval.", hint: "5 Documents" },
  documents: { why: "No documents yet — the architect drafts them after kickoff.", hint: "/kickoff" },
  diffs: { why: "No code changes yet — developers edit once a sprint runs.", hint: "4 Board" },
  git: { why: "Nothing integrated yet — merges land after review.", hint: "4 Board" },
  qa: { why: "No QA runs yet — QA runs after the first merge.", hint: "/qa run" },
  memory: { why: "No memory notes yet — agents write them as they work.", hint: "2 Agents" },
  graph: { why: "The code graph is empty — it builds after the first commit.", hint: "i Ingestion" },
  ingestion: { why: "Nothing ingested — greenfield projects start empty.", hint: "/ingest <path>" },
  timeline: { why: "No checkpoints yet — one is taken at every phase change.", hint: "1 Mission" },
  approvals: { why: "No approvals waiting.", hint: "1 Mission" },
  environment: { why: "Environment not scanned yet.", hint: "/env scan" },
  preflight: { why: "Environment not scanned yet.", hint: "/env scan" },
  advisor: { why: "No advisor consultations yet.", hint: "/advisor ask <question>" },
  costs: { why: "No LLM usage yet.", hint: "/budget set <usd>" },
  logs: { why: "No calls traced yet: every LLM, tool and memory call appears here in full.", hint: "f filter" },
};

export const emptyCopy = (screen: string) => EMPTY_COPY[screen] ?? { why: "Nothing here yet.", hint: "? help" };
