// Units used everywhere (design §4.4): `$0.00`, `12k` tokens, `4m 12s`.
export { formatDuration, formatTokens, formatUsd, shortSha } from "@agileforge/shared";

const PHASE_LABELS: Record<string, string> = {
  initializing: "Setting up",
  preflight: "Checking machine",
  ingesting: "Reading inputs",
  team_forming: "Forming the team",
  kickoff: "Kickoff",
  docs_draft: "Writing docs",
  sme_review: "Your review",
  sprint_planning: "Sprint planning",
  sprint_active: "Sprint running",
  sprint_review: "Sprint review",
  retro: "Retro",
  verifying: "Verifying",
  completed: "Completed",
  failed: "Failed",
};

/** `sprint_active` → "Sprint running": lifecycle phases as people say them. */
export function phaseLabel(phase: string | undefined | null): string {
  if (!phase) return "—";
  return PHASE_LABELS[phase] ?? phase.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

export function clock(ts: number): string {
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Truncate to `n` visible columns with an ellipsis (design §4.4). */
export function trunc(s: string, n: number): string {
  if (n <= 0) return "";
  return s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`;
}

export function pad(s: string, n: number): string {
  const t = trunc(s, n);
  return t + " ".repeat(Math.max(0, n - t.length));
}

export function bar(frac: number, width: number): string {
  const f = Math.max(0, Math.min(1, frac));
  const full = Math.round(f * width);
  return "█".repeat(full) + "░".repeat(Math.max(0, width - full));
}
