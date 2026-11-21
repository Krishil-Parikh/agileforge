// One colour per agent everywhere: nav dot, event stream, board cards, diff attribution (design §4.2).
export const ROLE_COLORS: Record<string, string> = {
  scrum_master: "#bb9af7",
  architect: "#7dcfff",
  judge: "#7dcfff",
  "developer:frontend": "#9ece6a",
  "developer:backend": "#e0af68",
  "developer:data": "#73daca",
  "developer:infra": "#2ac3de",
  developer: "#9ece6a",
  qa: "#ff9e64",
  verifier: "#ff007c",
  advisor: "#2ac3de",
  system: "#565f89",
  you: "#ffffff",
};

export function agentColor(role: string | null | undefined, lane?: string | null): string {
  if (!role) return ROLE_COLORS.system!;
  if (role === "developer" && lane) return ROLE_COLORS[`developer:${lane}`] ?? ROLE_COLORS.developer!;
  return ROLE_COLORS[role] ?? ROLE_COLORS.system!;
}

/** Stable colour for an agent id when the role is unknown (e.g. "dev-be-01"). */
export function colorForAgentId(id: string | null | undefined): string {
  if (!id) return ROLE_COLORS.system!;
  if (id === "you" || id === "sme") return ROLE_COLORS.you!;
  if (/^sm\b|scrum/.test(id)) return ROLE_COLORS.scrum_master!;
  if (/arch|judge/.test(id)) return ROLE_COLORS.architect!;
  if (/fe|front/.test(id)) return ROLE_COLORS["developer:frontend"]!;
  if (/be|back/.test(id)) return ROLE_COLORS["developer:backend"]!;
  if (/data/.test(id)) return ROLE_COLORS["developer:data"]!;
  if (/ops|infra/.test(id)) return ROLE_COLORS["developer:infra"]!;
  if (/^qa/.test(id)) return ROLE_COLORS.qa!;
  if (/verif/.test(id)) return ROLE_COLORS.verifier!;
  if (/advis/.test(id)) return ROLE_COLORS.advisor!;
  if (/dev/.test(id)) return ROLE_COLORS.developer!;
  return ROLE_COLORS.system!;
}
