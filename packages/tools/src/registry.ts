// Tools are registered per role, never all at once (TA §9.3).
import { consultTools } from "./consult.ts";
import { contractTools } from "./contracts.ts";
import { hashlineTool } from "./edit/hashline.ts";
import { editTool } from "./edit/replace.ts";
import { globTool, grepTool, listTool, readTool, writeTool } from "./fs.ts";
import { gitCommitTool, gitDiffTool, gitStatusTool } from "./git.ts";
import { integrationContinueTool } from "./integration.ts";
import { lspTools } from "./lsp/tools.ts";
import { runTestsTool } from "./run-tests.ts";
import { shellKillTool, shellStatusTool, shellTool } from "./shell.ts";
import type { Tool } from "./types.ts";

export type EditStrategy = "replace" | "hashline";

const BASE: Tool[] = [
  readTool,
  listTool,
  globTool,
  grepTool,
  writeTool,
  shellTool,
  shellStatusTool,
  shellKillTool,
  gitStatusTool,
  gitDiffTool,
  gitCommitTool,
  runTestsTool,
  ...contractTools,
  ...lspTools,
  integrationContinueTool,
  ...consultTools,
];

export class ToolRegistry {
  private tools = new Map<string, Tool>();

  constructor(tools: Tool[] = []) {
    for (const t of tools) this.add(t);
  }

  add(t: Tool): this {
    this.tools.set(t.name, t);
    return this;
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  /** The subset a role may use, in the order the profile lists them. Unknown names are skipped. */
  pick(names: string[]): Tool[] {
    return names.map((n) => this.tools.get(n)).filter((t): t is Tool => !!t);
  }
}

/** Built-in tools, with `edit` bound to the chosen strategy. Later packages add graph/memory/contract tools. */
export function builtinTools(strategy: EditStrategy = "replace"): ToolRegistry {
  return new ToolRegistry([...BASE, strategy === "hashline" ? hashlineTool : editTool]);
}
