// /command registry shared by the command palette and the command bar (design §5.2, §10).
// Commands call the daemon API only through the context's `api`; they never mutate client state themselves.
import { COMMAND_SPECS, type DaemonClient } from "@agileforge/events";
import type { ScreenId } from "./keymap.ts";

export interface CommandContext {
  api: DaemonClient;
  projectId: string | null;
  navigate: (s: ScreenId) => void;
  notify: (msg: string, level?: "info" | "warn" | "error") => void;
  quit: () => void;
  /** Open a project by id or name (TUI only). */
  open?: (idOrName: string) => void;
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

// ---- every DESIGN §5.2 command, generated from the shared catalog (the CLI uses the same table) ----
for (const spec of COMMAND_SPECS) {
  defineCommand({
    name: spec.name,
    ...(spec.args ? { args: spec.args } : {}),
    summary: spec.summary,
    ...(spec.project ? { project: true } : {}),
    run: async (c, args) => {
      if (spec.name === "open") {
        if (!args[0]) throw new Error("usage: /open <project>");
        if (!c.open) throw new Error("opening projects is not available here");
        c.open(args[0]);
        return;
      }
      const out = spec.run ? await spec.run(c.api, c.projectId, args) : undefined;
      if (out?.message) c.notify(out.message, "info");
      if (spec.screen) c.navigate(spec.screen as ScreenId);
    },
  });
}
defineCommand({ name: "quit", summary: "quit the TUI (the daemon keeps running)", run: (c) => c.quit() });
