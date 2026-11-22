// Degraded modes (TA §21.3): a skipped capability becomes a recorded mode with a re-plan rule, not a crash.
export interface DegradedMode {
  id: string;
  label: string;
  /** What changes for the team. */
  effect: string;
  /** Install recipes that would clear the mode. */
  fixedBy: string[];
  /** Task-card signals that this mode blocks (stack tags / keywords). */
  blocks: RegExp[];
  /** Prompt line added to every agent's constraints while the mode is active. */
  instruction: string;
}

export const DEGRADED_MODES: DegradedMode[] = [
  {
    id: "no_docker",
    label: "No Docker",
    effect: "Use local Postgres/SQLite instead of containers; container/compose tasks move to the deferred list.",
    fixedBy: ["docker"],
    blocks: [/\b(docker|compose|container|dockerfile|kubernetes|k8s)\b/i],
    instruction:
      "Docker is unavailable: run services natively (SQLite or a local DB) and do not write tasks that need containers.",
  },
  {
    id: "no_network_install",
    label: "No package installs",
    effect: "Agents must use available dependencies or vendor small ones.",
    fixedBy: [],
    blocks: [],
    instruction: "Package installs are disabled: use only dependencies already present, or vendor tiny helpers.",
  },
  {
    id: "no_gpu",
    label: "No GPU",
    effect: "ML tasks use CPU and small data samples; full training is deferred.",
    fixedBy: [],
    blocks: [/\b(train(ing)?|fine-?tune|cuda|gpu)\b/i],
    instruction: "No GPU: train on small samples on CPU; defer full training runs.",
  },
  {
    id: "no_graphify",
    label: "No code graph",
    effect: "The built-in Graphify build failed; graph tools return nothing until the next ingestion or merge refresh.",
    fixedBy: [],
    blocks: [],
    instruction: "The code graph is unavailable; use grep/glob/read for navigation.",
  },
  {
    id: "no_browser",
    label: "No browser",
    effect: "E2E UI tests become API-level tests; screenshots are skipped.",
    fixedBy: ["playwright"],
    blocks: [/\b(playwright|e2e ui|screenshot|browser test)\b/i],
    instruction: "No browser: write API-level tests instead of browser E2E tests.",
  },
  {
    id: "no_embeddings",
    label: "No embeddings",
    effect: "Memory retrieval uses FTS5 keyword search plus the code graph only.",
    fixedBy: ["ollama-embed", "local-embed"],
    blocks: [],
    instruction: "Semantic memory search is unavailable; search memory with exact names and keywords.",
  },
  {
    id: "no_sandbox",
    label: "No sandbox",
    effect: "Commands run unconfined on this machine (shown red). Writes are still checked against leases and paths.",
    fixedBy: ["srt-windows", "docker"],
    blocks: [],
    instruction:
      "There is no OS sandbox: be conservative with shell commands and never touch files outside your worktree.",
  },
];

export function lspMode(lang: string): DegradedMode {
  return {
    id: `no_lsp:${lang}`,
    label: `No ${lang} language server`,
    effect: "Diagnostics fall back to compiler/linter output.",
    fixedBy: [lang === "typescript" ? "ts-lsp" : lang === "python" ? "pyright" : lang],
    blocks: [],
    instruction: `No ${lang} language server: check types by running the compiler/linter instead of lsp_diagnostics.`,
  };
}

export function modeById(id: string): DegradedMode | undefined {
  if (id.startsWith("no_lsp:")) return lspMode(id.slice(7));
  return DEGRADED_MODES.find((m) => m.id === id);
}

export interface ReplanResult {
  blocked: Array<{ taskId: string; mode: string; reason: string }>;
  ok: string[];
}

/** Which tasks can't proceed under the active modes (they are blocked with a reason; the rest continue). */
export function replan(modes: string[], tasks: Array<{ id: string; text: string }>): ReplanResult {
  const active = modes.map(modeById).filter((m): m is DegradedMode => !!m);
  const blocked: ReplanResult["blocked"] = [];
  const ok: string[] = [];
  for (const t of tasks) {
    const hit = active.find((m) => m.blocks.some((re) => re.test(t.text)));
    if (hit) blocked.push({ taskId: t.id, mode: hit.id, reason: `deferred: ${hit.label} — ${hit.effect}` });
    else ok.push(t.id);
  }
  return { blocked, ok };
}

export const constraintsFor = (modes: string[]) =>
  modes
    .map(modeById)
    .filter((m): m is DegradedMode => !!m)
    .map((m) => `- ${m.instruction}`)
    .join("\n");
