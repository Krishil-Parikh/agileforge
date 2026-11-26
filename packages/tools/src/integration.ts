// integration_continue (plan P10-13; TA §17.2): the agent's "I resolved the conflicts" step in integration mode.
// Speaks only through ctx.integration (worker → daemon → gitops) so `tools` keeps its dependency directions (§6.3).
import { z } from "zod";
import { defineTool } from "./types.ts";

export const integrationContinueTool = defineTool({
  name: "integration_continue",
  description:
    "Integration mode only: after editing every conflicted file (all <<<<<<< ======= >>>>>>> markers removed, both sides' intent kept), continue the rebase onto integrated. Reports any conflicts that remain or that the next commit raises.",
  args: z.object({}),
  mutates: true,
  async run(_a, ctx) {
    if (!ctx.integration) return { content: "integration mode is not wired in this runtime", isError: true };
    const r = await ctx.integration.continue();
    if (r.status === "rebased") return { content: "rebase finished: your branch now sits on top of integrated." };
    if (r.status === "not_integrating") return { content: "no rebase is in progress; nothing to continue." };
    return {
      content:
        r.status === "unresolved"
          ? `conflict markers remain; resolve them first:\n${r.report}`
          : `the next commit conflicts too; resolve these and call integration_continue again:\n${r.report}`,
      isError: true,
    };
  },
});
