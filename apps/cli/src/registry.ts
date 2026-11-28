// Registry of project-level CLI commands. Each mirrors a TUI action (design §12: every action is a CLI command).
import type { DaemonClient, ProjectSummary } from "@agileforge/events";
import { formatUsd } from "@agileforge/shared";
import { dim, table } from "./table.ts";

export interface CommandContext {
  client: DaemonClient;
  args: string[];
  out: (s: string) => void;
}

export interface CliCommand {
  usage: string;
  summary: string;
  run(ctx: CommandContext): Promise<number>;
}

export const COMMANDS: Record<string, CliCommand> = {
  projects: {
    usage: "projects",
    summary: "list projects",
    async run({ client, out }) {
      const ps = await client.get<ProjectSummary[]>("/projects");
      if (!ps.length) {
        out(dim("No projects yet — run `virtualpod new`."));
        return 0;
      }
      out(
        table(
          ["id", "name", "phase", "state", "spend", "⚑"],
          ps.map((p) => [
            p.id,
            p.name,
            p.phase,
            p.badge,
            `${formatUsd(p.spentUsd)}/${formatUsd(p.budgetUsd)}`,
            String(p.pendingApprovals),
          ]),
        ),
      );
      return 0;
    },
  },
};

export function register(name: string, cmd: CliCommand): void {
  COMMANDS[name] = cmd;
}
