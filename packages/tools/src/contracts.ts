// Contract tools (plan P10-06; TA §16.4): the agent-facing surface of the commitment ledger. The tools only
// speak through ctx.contracts (worker → daemon bridge) so `tools` keeps its dependency directions (§6.3) and
// the ledger logic stays daemon-side. `mutates` on propose/accept so the ledger rules can gate them.
import { z } from "zod";
import { defineTool, type ToolResult } from "./types.ts";

const notWired = (): ToolResult => ({ content: "contracts are not wired in this runtime", isError: true });

const Kind = z.enum(["api_contract", "db_schema", "type_def", "event_schema", "file_scope"]);

export const contractProposeTool = defineTool({
  name: "contract_propose",
  description:
    "Propose a machine-checkable contract (api_contract/db_schema/type_def/event_schema/file_scope) to the listed consumer agents. The spec must be complete: OpenAPI fragment, DDL, .d.ts, JSON Schema or glob list. Returns the ledger id and version.",
  args: z.object({
    name: z
      .string()
      .min(3)
      .regex(/^[\w.-]+$/, "name is a slug like orders-api-v1"),
    kind: Kind,
    spec: z.string().min(10),
    consumers: z.array(z.string()).default([]),
  }),
  mutates: true,
  async run(args, ctx) {
    if (!ctx.contracts) return notWired();
    const c = await ctx.contracts.propose({ ...args, consumers: args.consumers.filter((x) => x !== ctx.agentId) });
    return {
      content: `proposed ${args.name} v${c.version} (${c.status}), ledger id ${c.id}. Consumers were notified; parallel tasks may start once it is agreed.`,
      details: { contract: c },
    };
  },
});

export const contractAcceptTool = defineTool({
  name: "contract_accept",
  description: "Accept the newest version of a contract you were proposed (agrees to build against it).",
  args: z.object({ name: z.string().min(3) }),
  mutates: true,
  async run(args, ctx) {
    if (!ctx.contracts) return notWired();
    const c = await ctx.contracts.latest(args.name);
    if (!c) return { content: `no contract named ${args.name}`, isError: true };
    const r = await ctx.contracts.accept(c.id);
    return { content: `accepted ${args.name} v${c.version} (status: ${r.status})`, details: { contract: c } };
  },
});

export const contractCheckTool = defineTool({
  name: "contract_check",
  description:
    "Verify a contract against YOUR workspace: api/db/type/event run their checker on this worktree; pass = you can build on it, fail = reject with the detail as the note (this feeds the 3-round negotiation).",
  args: z.object({ name: z.string().min(3), reject_note: z.string().optional() }),
  mutates: false,
  async run(args, ctx) {
    if (!ctx.contracts) return notWired();
    const c = await ctx.contracts.latest(args.name);
    if (!c) return { content: `no contract named ${args.name}`, isError: true };
    const r = await ctx.contracts.check(c.id);
    if (r.ok) return { content: `${args.name} v${c.version} CHECKS against this worktree: ${r.detail}` };
    if (!args.reject_note)
      return {
        content: `${args.name} v${c.version} DOES NOT check: ${r.detail}\nRe-check with reject_note to push back (round-aware).`,
        isError: true,
      };
    const rej = await ctx.contracts.reject(c.id, args.reject_note);
    return {
      content: rej.escalated
        ? `rejection sent; rounds exhausted — the ARCHITECT decided: contract now ${rej.status} at the newest version.`
        : `rejected ${args.name} v${c.version}: producer notified (status ${rej.status}).`,
      details: { escalated: rej.escalated },
    };
  },
});

export const contractTools = [contractProposeTool, contractAcceptTool, contractCheckTool];
