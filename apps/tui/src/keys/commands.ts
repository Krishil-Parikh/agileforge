// /command registry shared by the command palette and the command bar (design §5.2, §10).
// Commands call the daemon API only through the context's `api`; they never mutate client state themselves.
import type { DaemonClient } from "@agileforge/events";
import type { ScreenId } from "./keymap.ts";

export interface CommandContext {
  api: DaemonClient;
  projectId: string | null;
  navigate: (s: ScreenId) => void;
  notify: (msg: string, level?: "info" | "warn" | "error") => void;
  quit: () => void;
}

export interface Command {
  name: string;
  args?: string;
  summary: string;
  /** Requires an open project. */
  project?: boolean;
  run(ctx: CommandContext, args: string[]): Promise<void> | void;
}

const reg = new Map<string, Command>();

export function defineCommand(c: Command): void {
  reg.set(c.name, c);
}

export function allCommands(): Command[] {
  return [...reg.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Splits `/agent message dev-be-01 "check enum casing"` into ["agent","message","dev-be-01","check enum casing"]. */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

/** Longest registered prefix wins: "agent message" before "agent". */
export function findCommand(tokens: string[]): { cmd: Command; args: string[] } | undefined {
  for (let n = Math.min(3, tokens.length); n > 0; n--) {
    const name = tokens.slice(0, n).join(" ");
    const cmd = reg.get(name);
    if (cmd) return { cmd, args: tokens.slice(n) };
  }
  return undefined;
}

export async function runCommandLine(line: string, ctx: CommandContext): Promise<void> {
  const tokens = tokenize(line.replace(/^\//, ""));
  if (!tokens.length) return;
  const hit = findCommand(tokens);
  if (!hit) return ctx.notify(`unknown command: /${tokens.join(" ")}`, "warn");
  if (hit.cmd.project && !ctx.projectId) return ctx.notify("open a project first (/open <project>)", "warn");
  try {
    await hit.cmd.run(ctx, hit.args);
  } catch (e) {
    ctx.notify(String(e instanceof Error ? e.message : e), "error");
  }
}

/** `:dev-be-01 text` → steering; `:dev-be-01+ text` → follow-up (design §7.3). */
export function parseMessageLine(line: string): { agentId: string; text: string; followUp: boolean } | undefined {
  const m = /^:?(\S+?)(\+)?\s+([\s\S]+)$/.exec(line.trim());
  if (!m) return undefined;
  return { agentId: m[1]!, followUp: !!m[2], text: m[3]!.trim() };
}

const p = (id: string | null) => `/projects/${encodeURIComponent(id ?? "")}`;

// ---- built-in commands (more are registered by later screens) ----
defineCommand({ name: "help", summary: "show help", run: (c) => c.navigate("launcher") });
defineCommand({ name: "quit", summary: "quit the TUI (the daemon keeps running)", run: (c) => c.quit() });
defineCommand({ name: "new", summary: "new project wizard", run: (c) => c.navigate("wizard") });
defineCommand({ name: "timeline", summary: "checkpoint timeline", project: true, run: (c) => c.navigate("timeline") });
defineCommand({ name: "team", summary: "team roster", project: true, run: (c) => c.navigate("roster") });
defineCommand({ name: "costs", summary: "costs & telemetry", project: true, run: (c) => c.navigate("costs") });
defineCommand({
  name: "pause",
  summary: "pause the project",
  project: true,
  run: async (c) => {
    await c.api.post(`${p(c.projectId)}/pause`);
  },
});
defineCommand({
  name: "resume",
  summary: "resume the project",
  project: true,
  run: async (c) => {
    await c.api.post(`${p(c.projectId)}/resume`);
  },
});
defineCommand({
  name: "checkpoint",
  args: '"<label>"',
  summary: "create a manual checkpoint",
  project: true,
  run: async (c, a) => {
    await c.api.post(`${p(c.projectId)}/checkpoints`, { label: a.join(" ") || "manual" });
  },
});
defineCommand({
  name: "agent message",
  args: '<id> "…"',
  summary: "send a steering message to an agent",
  project: true,
  run: async (c, [id, ...text]) => {
    await c.api.post(`${p(c.projectId)}/agents/${id}/message`, { text: text.join(" "), followUp: false });
  },
});
defineCommand({
  name: "env check",
  summary: "re-run the environment scan",
  run: async (c) => {
    await c.api.get("/env?fresh=1");
    c.navigate("environment");
  },
});
