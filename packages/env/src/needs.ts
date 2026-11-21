// What a project needs (TA §21.1): from ingestion stack tags, later from the TA document and task cards.
import type { Need } from "./types.ts";

/** stack tag → tools it implies. */
export const TAG_NEEDS: Record<string, string[]> = {
  node: ["node", "npm"],
  typescript: ["node", "ts-lsp"],
  nextjs: ["node", "ts-lsp"],
  react: ["node", "ts-lsp"],
  bun: ["bun"],
  python: ["python", "pyright"],
  fastapi: ["python", "pyright"],
  django: ["python", "pyright"],
  pytorch: ["python", "nvidia-smi"],
  docker: ["docker"],
  "docker-compose": ["docker"],
  postgres: ["docker"],
  go: ["gopls"],
  rust: ["rust-analyzer"],
  playwright: ["playwright"],
  github: ["gh"],
  mermaid: ["mmdc"],
};

export const CORE_NEEDS: Need[] = [
  { tool: "git", neededBy: "core" },
  { tool: "bun", neededBy: "core" },
];

export function needsFromTags(tags: string[]): Need[] {
  const out: Need[] = [...CORE_NEEDS];
  for (const t of tags) for (const tool of TAG_NEEDS[t.toLowerCase()] ?? []) out.push({ tool, neededBy: `stack:${t}` });
  return dedupe(out);
}

/** Keywords in a task card that imply a tool (`docker compose up` → docker). */
const TASK_SIGNALS: Array<[RegExp, string]> = [
  [/\bdocker|compose|container\b/i, "docker"],
  [/\bplaywright|e2e\b/i, "playwright"],
  [/\bpytest|python\b/i, "python"],
  [/\bmermaid\b/i, "mmdc"],
  [/\bgh |github cli\b/i, "gh"],
];

export function needsFromTask(taskId: string, text: string): Need[] {
  return TASK_SIGNALS.filter(([re]) => re.test(text)).map(([, tool]) => ({ tool, neededBy: `task:${taskId}` }));
}

export function dedupe(needs: Need[]): Need[] {
  const seen = new Set<string>();
  return needs.filter((n) => {
    const k = `${n.tool}|${n.neededBy}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
