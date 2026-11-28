// `agileforge pause|resume|checkpoint|checkpoints|restart` (design §5.2, §12: every TUI action is a CLI command).
import { register } from "../registry.ts";
import { dim, green, table, yellow } from "../table.ts";
import { flag } from "./project.ts";

function usage(out: (s: string) => void, text: string): number {
  out(text);
  return 2;
}

interface Ckpt {
  id: string;
  label: string;
  kind: string;
  timeline_id: string;
  created_at: number;
  integrated_sha: string;
}

register("pause", {
  usage: "pause <project>",
  summary: "pause a project (agents stop at the next turn boundary)",
  async run({ client, args, out }) {
    if (!args[0]) return usage(out, "usage: virtualpod pause <project>");
    await client.post(`/projects/${args[0]}/pause`, { reason: "paused from CLI" });
    out(yellow("paused"));
    return 0;
  },
});

register("resume", {
  usage: "resume <project>",
  summary: "resume a paused or recovered project",
  async run({ client, args, out }) {
    if (!args[0]) return usage(out, "usage: virtualpod resume <project>");
    await client.post(`/projects/${args[0]}/resume`, {});
    out(green("resumed"));
    return 0;
  },
});

register("checkpoint", {
  usage: 'checkpoint <project> ["label"]',
  summary: "create a manual checkpoint",
  async run({ client, args, out }) {
    if (!args[0]) return usage(out, 'usage: virtualpod checkpoint <project> ["label"]');
    const c = await client.post<Ckpt>(`/projects/${args[0]}/checkpoints`, {
      label: args.slice(1).join(" ") || "Manual checkpoint",
    });
    out(`${green("📍")} ${c.id} ${c.label}`);
    return 0;
  },
});

register("checkpoints", {
  usage: "checkpoints <project>",
  summary: "list the checkpoint timeline (all timelines)",
  async run({ client, args, out }) {
    if (!args[0]) return usage(out, "usage: virtualpod checkpoints <project>");
    const list = await client.get<Ckpt[]>(`/projects/${args[0]}/checkpoints`);
    out(
      table(
        ["id", "label", "kind", "timeline", "integrated", "when"],
        list.map((c) => [
          c.id,
          c.label,
          c.kind,
          c.timeline_id.slice(-6),
          c.integrated_sha.slice(0, 7),
          new Date(c.created_at).toLocaleString(),
        ]),
      ),
    );
    return 0;
  },
});

register("restart", {
  usage: "restart <project> <checkpoint-id> [--yes <first word of label>]",
  summary: "fork the project from a checkpoint (old timeline stays browsable)",
  async run({ client, args, out }) {
    const [project, ckpt] = args;
    if (!project || !ckpt) return usage(out, "usage: virtualpod restart <project> <checkpoint-id> [--yes <word>]");
    const prev = await client.get<{
      checkpoint: Ckpt;
      laterCheckpoints: number;
      merges: number;
      tasksTouched: number;
      documents: number;
      events: number;
    }>(`/projects/${project}/restart/preview?checkpointId=${encodeURIComponent(ckpt)}`);
    out(`Restarting from ${prev.checkpoint.label} discards on this timeline:`);
    out(
      `  ${prev.merges} merges · ${prev.tasksTouched} task changes · ${prev.documents} document versions · ${prev.laterCheckpoints} later checkpoints · ${prev.events} events`,
    );
    out(dim("  (nothing is deleted — the current timeline stays browsable)"));
    const word = prev.checkpoint.label.split(/\s+/)[0] ?? "";
    const yes = flag(args, "yes");
    if (yes === undefined) {
      out(`re-run with --yes ${word} to confirm`);
      return 1;
    }
    const r = await client.post<{ timelineId: string; phase: string }>(`/projects/${project}/restart`, {
      checkpointId: ckpt,
      confirm: yes,
    });
    out(
      `${green("forked")} → timeline ${r.timelineId} at phase ${r.phase} (paused; run \`virtualpod resume ${project}\`)`,
    );
    return 0;
  },
});

interface TeamSeat {
  id: string;
  role: string;
  displayName: string;
  lane: string | null;
  modelProfile: string;
}

register("team", {
  usage: "team <project> [approve]",
  summary: "show the proposed team, or approve it so the run continues",
  async run({ client, args, out }) {
    if (!args[0]) return usage(out, "usage: virtualpod team <project> [approve]");
    if (args[1] === "approve") {
      const r = await client.post<{ approved: boolean; already?: boolean }>(`/projects/${args[0]}/team`, {
        action: "approve",
      });
      out(r.already ? dim("the team was already approved") : green("team approved · the run continues"));
      return 0;
    }
    const t = await client.get<{ approved: boolean; roster: { seats: TeamSeat[] } }>(`/projects/${args[0]}/team`);
    out(
      table(
        ["seat", "role", "lane", "model"],
        t.roster.seats.map((x) => [x.displayName, x.role, x.lane ?? "", x.modelProfile]),
      ),
    );
    out(t.approved ? green("approved") : yellow(`not approved yet · run: virtualpod team ${args[0]} approve`));
    return 0;
  },
});
