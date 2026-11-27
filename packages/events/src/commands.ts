// The DESIGN §5.2 command set, declared once (plan P12-05; DESIGN §12 "every TUI action is also a CLI command").
// Each command is an API call against the daemon (+ the screen the TUI opens after it). The TUI palette / command bar
// and the CLI are both generated from this table, so the two can never drift apart. Lives in `events` because it is
// the client API surface both apps may depend on (§6.3).
import type { DaemonClient } from "./client.ts";

export interface CommandSpec {
  name: string;
  /** Argument hint shown in the palette/help, e.g. `<task> <agent>`. */
  args?: string;
  summary: string;
  /** Needs an open project. */
  project?: boolean;
  /** Screen the TUI opens after running it (ScreenId in apps/tui). */
  screen?: string;
  /** Positional argument kinds, for Tab completion in the palette. */
  complete?: Array<"agent" | "task" | "checkpoint" | "approval" | "doc" | "mode" | "topic" | "scope" | "project">;
  /** Absent = navigation only (the screen). */
  run?(c: DaemonClient, projectId: string | null, args: string[]): Promise<CommandOutcome>;
}

export interface CommandOutcome {
  message?: string;
  data?: unknown;
}

const P = (id: string | null) => `/projects/${encodeURIComponent(id ?? "")}`;
const need = (args: string[], n: number, usage: string) => {
  if (args.length < n || args.slice(0, n).some((a) => !a)) throw new Error(`usage: /${usage}`);
};
const DOCS = ["PRD", "TA", "DESIGN"];
const docKind = (a: string | undefined) => {
  const k = String(a ?? "").toUpperCase();
  if (!DOCS.includes(k)) throw new Error("doc must be prd, ta or design");
  return k;
};

export const COMMAND_SPECS: CommandSpec[] = [
  { name: "help", summary: "show help", screen: "launcher" },
  { name: "new", summary: "new project wizard", screen: "wizard" },
  { name: "open", args: "<project>", summary: "open a project", complete: ["project"] },
  {
    name: "pause",
    summary: "pause the project",
    project: true,
    run: async (c, id) => (await c.post(`${P(id)}/pause`), { message: "paused" }),
  },
  {
    name: "resume",
    summary: "resume the project",
    project: true,
    run: async (c, id) => (await c.post(`${P(id)}/resume`), { message: "resumed" }),
  },
  {
    name: "checkpoint",
    args: '"<label>"',
    summary: "create a manual checkpoint",
    project: true,
    run: async (c, id, a) => {
      const r = await c.post<{ id?: string }>(`${P(id)}/checkpoints`, { label: a.join(" ") || "manual" });
      return { message: `checkpoint ${r?.id ?? "created"}`, data: r };
    },
  },
  {
    name: "restart",
    args: "<checkpoint>",
    summary: "fork-restart from a checkpoint",
    project: true,
    screen: "timeline",
    complete: ["checkpoint"],
    run: async (c, id, a) => {
      need(a, 1, "restart <checkpoint>");
      return { message: `restarted from ${a[0]}`, data: await c.post(`${P(id)}/restart`, { checkpointId: a[0] }) };
    },
  },
  { name: "timeline", summary: "checkpoint timeline", project: true, screen: "timeline" },
  {
    name: "agent message",
    args: '<id> "…"',
    summary: "steer an agent (follow-up: /agent followup)",
    project: true,
    complete: ["agent"],
    run: async (c, id, [aid, ...text]) => {
      need([aid ?? "", text.join(" ")], 2, 'agent message <id> "…"');
      await c.post(`${P(id)}/agents/${aid}/message`, { text: text.join(" "), followUp: false });
      return { message: `→ ${aid}` };
    },
  },
  {
    name: "agent followup",
    args: '<id> "…"',
    summary: "queue a follow-up for an agent",
    project: true,
    complete: ["agent"],
    run: async (c, id, [aid, ...text]) => {
      need([aid ?? "", text.join(" ")], 2, 'agent followup <id> "…"');
      await c.post(`${P(id)}/agents/${aid}/message`, { text: text.join(" "), followUp: true });
      return { message: `→ ${aid} (follow-up)` };
    },
  },
  ...(["pause", "resume", "restart"] as const).map(
    (action): CommandSpec => ({
      name: `agent ${action}`,
      args: "<id>",
      summary: `${action} one agent`,
      project: true,
      complete: ["agent"],
      run: async (c, id, a) => {
        need(a, 1, `agent ${action} <id>`);
        await c.post(`${P(id)}/agents/${a[0]}/${action}`);
        return { message: `${a[0]}: ${action}` };
      },
    }),
  ),
  {
    name: "agent mode",
    args: "<id> <mode>",
    summary: "switch an agent's mode",
    project: true,
    complete: ["agent", "mode"],
    run: async (c, id, a) => {
      need(a, 2, "agent mode <id> <mode>");
      await c.post(`${P(id)}/agents/${a[0]}/mode`, { mode: a[1] });
      return { message: `${a[0]} → ${a[1]} mode (at its next turn)` };
    },
  },
  {
    name: "retry",
    args: "<task>",
    summary: "retry a task (fresh session)",
    project: true,
    complete: ["task"],
    run: async (c, id, a) => (
      need(a, 1, "retry <task>"), await c.post(`${P(id)}/tasks/${a[0]}/retry`), { message: `${a[0]} queued again` }
    ),
  },
  {
    name: "reassign",
    args: "<task> <agent>",
    summary: "reassign a task",
    project: true,
    complete: ["task", "agent"],
    run: async (c, id, a) => {
      need(a, 2, "reassign <task> <agent>");
      await c.post(`${P(id)}/tasks/${a[0]}/reassign`, { agentId: a[1] });
      return { message: `${a[0]} → ${a[1]}` };
    },
  },
  {
    name: "cancel",
    args: "<task>",
    summary: "cancel a task",
    project: true,
    complete: ["task"],
    run: async (c, id, a) => (
      need(a, 1, "cancel <task>"), await c.post(`${P(id)}/tasks/${a[0]}/cancel`), { message: `${a[0]} canceled` }
    ),
  },
  { name: "task new", summary: "add a task card (board)", project: true, screen: "board" },
  { name: "sprint plan", summary: "sprint planning (board)", project: true, screen: "board" },
  { name: "sprint review", summary: "sprint review (meetings)", project: true, screen: "meetings" },
  {
    name: "standup now",
    summary: "run a standup now",
    project: true,
    screen: "meetings",
    run: async (c, id) => (await c.post(`${P(id)}/standup`), { message: "standup requested" }),
  },
  {
    name: "qa run",
    summary: "run the test suite on integrated",
    project: true,
    screen: "qa",
    run: async (c, id) => {
      const r = await c.post<{ passed: number; failed: number }>(`${P(id)}/qa/run`);
      return { message: `QA: ${r.passed} passed, ${r.failed} failed`, data: r };
    },
  },
  {
    name: "verify",
    summary: "run the verifier now (report only)",
    project: true,
    screen: "qa",
    run: async (c, id) => {
      const r = await c.post<{ detail: string }>(`${P(id)}/verify`);
      return { message: r.detail, data: r };
    },
  },
  {
    name: "advisor",
    args: "<topic> [agent]",
    summary: "ask an agent to consult the advisor",
    project: true,
    screen: "advisor",
    complete: ["topic", "agent"],
    run: async (c, id, a) => {
      need(a, 2, "advisor <topic> <agent>");
      await c.post(`${P(id)}/agents/${a[1]}/consult`, { topic: a[0] });
      return { message: `${a[1]} asked to consult the advisor (${a[0]})` };
    },
  },
  ...(["approve", "reject"] as const).map(
    (verb): CommandSpec => ({
      name: verb,
      args: "<id>",
      summary: `${verb} an approval`,
      project: true,
      complete: ["approval"],
      run: async (c, id, a) => {
        need(a, 1, `${verb} <id>`);
        await c.post(`${P(id)}/approvals/${a[0]}`, {
          decision: verb === "approve" ? "approved" : "rejected",
          response: a.length > 1 ? { text: a.slice(1).join(" ") } : null,
        });
        return { message: `${a[0]} ${verb === "approve" ? "approved" : "rejected"}` };
      },
    }),
  ),
  {
    name: "env check",
    summary: "re-run the environment scan",
    screen: "environment",
    run: async (c) => ({ data: await c.get("/env?fresh=1"), message: "environment re-scanned" }),
  },
  {
    name: "env install",
    args: "<tool>",
    summary: "install a missing tool (raises the install approval)",
    project: true,
    screen: "approvals",
    run: async (c, id, a) => {
      await c.post(`${P(id)}/preflight`, {});
      return { message: a[0] ? `preflight re-run — approve the ${a[0]} install card` : "preflight re-run" };
    },
  },
  {
    name: "docs open",
    args: "<prd|ta|design>",
    summary: "open a document",
    project: true,
    screen: "documents",
    complete: ["doc"],
    run: async (c, id, a) => ({ data: await c.get(`${P(id)}/documents/${docKind(a[0])}`) }),
  },
  {
    name: "docs approve",
    args: "[prd|ta|design]",
    summary: "approve documents (all three when none given)",
    project: true,
    complete: ["doc"],
    run: async (c, id, a) => {
      const kinds = a.length ? a.map(docKind) : DOCS;
      for (const k of kinds) await c.post(`${P(id)}/documents/${k}/review`, { action: "approve" });
      return { message: `approved ${kinds.join(", ")}` };
    },
  },
  {
    name: "memory search",
    args: '"<q>"',
    summary: "search project memory",
    project: true,
    screen: "memory",
    run: async (c, id, a) => (
      need(a, 1, 'memory search "<q>"'),
      { data: await c.get(`${P(id)}/memory/search?q=${encodeURIComponent(a.join(" "))}`) }
    ),
  },
  {
    name: "graph find",
    args: '"<symbol>"',
    summary: "find a symbol in the code graph",
    project: true,
    screen: "graph",
    run: async (c, id, a) => (
      need(a, 1, 'graph find "<symbol>"'), { data: await c.get(`${P(id)}/graph?q=${encodeURIComponent(a.join(" "))}`) }
    ),
  },
  {
    name: "budget set",
    args: "<project|sprint|advisor> <amount>",
    summary: "set a budget",
    project: true,
    screen: "costs",
    complete: ["scope"],
    run: async (c, id, a) => {
      need(a, 2, "budget set <project|sprint|advisor> <amount>");
      const key = { project: "project_usd", sprint: "per_sprint_usd", advisor: "advisor_calls_per_sprint" }[a[0]!];
      const n = Number(String(a[1]).replace(/^\$/, ""));
      if (!key) throw new Error("scope must be project, sprint or advisor");
      if (!Number.isFinite(n) || n < 0) throw new Error("amount must be a non-negative number");
      return {
        message: `${a[0]} budget → ${a[0] === "advisor" ? n : `$${n}`}`,
        data: await c.post(`${P(id)}/budget`, { [key]: n }),
      };
    },
  },
  { name: "costs", summary: "costs & telemetry", project: true, screen: "costs" },
  { name: "team", summary: "team roster", project: true, screen: "roster" },
];

export const commandSpec = (name: string) => COMMAND_SPECS.find((c) => c.name === name);

/** Splits `/agent message dev-01 "check enum casing"` into ["agent","message","dev-01","check enum casing"]. */
export function tokenizeCommand(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

/** Longest registered name wins ("agent message" before "agent"). */
export function matchCommand(tokens: string[]): { spec: CommandSpec; args: string[] } | undefined {
  for (let n = Math.min(3, tokens.length); n > 0; n--) {
    const spec = commandSpec(tokens.slice(0, n).join(" "));
    if (spec) return { spec, args: tokens.slice(n) };
  }
  return undefined;
}
