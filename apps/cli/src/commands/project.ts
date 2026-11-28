// `agileforge new`, `agileforge task run`, `agileforge tail` — CLI mirrors of TUI actions (design §12).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AnyEvent, CreateProjectInput, ProjectSummary } from "@agileforge/events";
import { register } from "../registry.ts";
import * as C from "../table.ts";

export function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}
export const has = (args: string[], name: string) => args.includes(`--${name}`);
/** Every value of a repeatable flag; each value may also be a comma-separated list. */
export function flags(args: string[], name: string): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    if (a === `--${name}` && args[i + 1])
      out.push(
        ...args[i + 1]!.split(",")
          .map((x) => x.trim())
          .filter(Boolean),
      );
  });
  return out;
}

/** One readable line per event, used by `tail --plain` and `task run`. */
export function plainLine(ev: AnyEvent, o: { plain?: boolean } = {}): string | null {
  // --plain (DESIGN §12, plan P12-11): no ANSI colour and words instead of glyphs, for screen readers and pipes.
  const P = !!o.plain;
  const green = (x: string) => (P ? x : C.green(x));
  const red = (x: string) => (P ? x : C.red(x));
  const yellow = (x: string) => (P ? x : C.yellow(x));
  const dim = (x: string) => (P ? x : C.dim(x));
  const g = (glyph: string, word: string) => (P ? word : glyph);
  const t = new Date(ev.ts).toISOString().slice(11, 19);
  const who = (ev.agentId ?? "daemon").padEnd(12);
  const p = ev.payload as Record<string, unknown>;
  switch (ev.type) {
    case "agent.text_delta":
    case "llm.stream_delta":
    case "tool.output":
    case "agent.thinking_summary":
      return null;
    case "tool.started":
      return `${t} ${who} ${g("◐", "started")} ${p.tool} ${p.argsSummary}`;
    case "tool.completed":
      return `${t} ${who} ${p.ok ? green(g("✓", "ok")) : red(g("✕", "FAILED"))} ${p.tool} ${p.summary} · ${p.durationMs}ms`;
    case "tool.denied":
      return `${t} ${who} ${red(g("⊘", "DENIED"))} ${p.tool} denied: ${p.reason}`;
    case "file.changed":
      return `${t} ${who} edit ${p.path} ${green(`+${p.added}`)} ${red(`${g("−", "-")}${p.removed}`)}`;
    case "task.stage_changed":
      return `${t} ${who} ${ev.taskId} ${p.from} ${g("→", "to")} ${p.to}${p.reason ? dim(` (${p.reason})`) : ""}`;
    case "git.merged":
      return `${t} ${who} ${green("merged")} ${ev.taskId} ${g("→", "into")} integrated ${String(p.integratedSha).slice(0, 7)}`;
    case "qa.run_completed":
      return `${t} ${who} qa ${p.passed} passed · ${p.failed} failed`;
    case "approval.requested":
      return `${t} ${who} ${yellow(g("⚑", "APPROVAL"))} ${p.title}`;
    case "approval.resolved":
      return `${t} ${who} approval ${p.status}${p.approvalId ? dim(` ${p.approvalId}`) : ""}`;
    case "project.error":
      return `${t} ${who} ${red(g("✕", "ERROR"))} ${p.phase} failed: ${oneLine(p.message, 160)}${p.willRetry ? dim(` (attempt ${p.attempt}, retrying)`) : ""}`;
    case "project.waiting":
      return `${t} ${who} ${yellow(g("⏸", "WAITING"))} waiting for you: ${p.reason} ${dim(`(${p.hint})`)}`;
    case "project.phase_changed":
      return `${t} ${who} ${yellow("phase")} ${p.from} ${g("→", "to")} ${p.to}`;
    case "project.paused":
    case "project.resumed":
      return `${t} ${who} ${yellow(ev.type === "project.paused" ? "PAUSED" : "resumed")}${p.reason ? dim(` (${p.reason})`) : ""}`;
    case "llm.usage":
      return `${t} ${who} llm ${p.model} ${dim(`${p.purpose ?? ""} in ${p.inputTokens} out ${p.outputTokens} $${Number(p.costUsd ?? 0).toFixed(4)}`)}`;
    case "llm.error":
      return `${t} ${who} ${red("llm error")} ${p.kind}: ${oneLine(p.message, 140)}`;
    case "llm.fallback":
      return `${t} ${who} ${yellow("fallback")} ${p.from} ${g("→", "to")} ${p.to}`;
    case "meeting.turn":
      return `${t} ${who} ${p.meetingId}${p.question ? `/${p.question}` : ""}: ${oneLine(p.text, 140)}${Array.isArray(p.unverified) && p.unverified.length ? red(` unverified: ${p.unverified.join(", ")}`) : ""}`;
    case "meeting.decision":
      return `${t} ${who} ${green("decided")} ${p.question}: ${p.decision}`;
    case "meeting.ended":
      return `${t} ${who} meeting ${p.meetingId} ended ${dim(String(p.summaryPath ?? ""))}`;
    case "supervisor.alert":
      return `${t} ${who} ${p.severity === "critical" ? red("ALERT") : yellow("alert")} ${p.detector}: ${oneLine(p.message, 140)}`;
    case "agent.status_changed":
      return `${t} ${who} ${p.from} ${g("→", "to")} ${p.to}`;
    case "agent.message":
      return `${t} ${who} message ${p.from} ${g("→", "to")} ${p.to}: ${oneLine(p.body, 140)}`;
    case "checkpoint.created":
      return `${t} ${who} checkpoint ${p.label ?? p.kind}`;
    case "qa.test_result":
      return p.status === "failed"
        ? `${t} ${who} ${red("test failed")} ${p.testId}${p.message ? `: ${oneLine(p.message, 120)}` : ""}`
        : null;
    default:
      return `${t} ${who} ${ev.type}${p && Object.keys(p).length ? dim(` ${oneLine(JSON.stringify(p), 120)}`) : ""}`;
  }
}

const oneLine = (v: unknown, n: number) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .slice(0, n);

register("new", {
  usage:
    'new --name <n> --problem "<text>" | --problem-file <f.md> [--doc <f>]… [--dataset <f>]… [--dir <path> [--in-place] | --github <url>] [--start]',
  summary: "create a project",
  async run({ client, args, out }) {
    const name = flag(args, "name");
    const problemArg = flag(args, "problem");
    const problemFile = flag(args, "problem-file");
    const problem = problemFile ? readFileSync(problemFile, "utf8") : problemArg;
    if (!name || !problem) {
      out(
        'usage: virtualpod new --name <n> --problem "<text>" | --problem-file <f.md> [--doc <f>]… [--dataset <f>]… [--dir <path> [--in-place] | --github <url>] [--start]',
      );
      return 2;
    }
    const dir = flag(args, "dir");
    const gh = flag(args, "github");
    const input: CreateProjectInput = {
      name,
      problemStatement: problem,
      source: gh
        ? { type: "github_url", url: gh }
        : dir
          ? { type: "local_dir", path: resolve(dir) }
          : { type: "greenfield" },
      workspaceMode: has(args, "in-place") ? "in_place" : "isolated",
    };
    // Same inputs as the wizard's "Documents & datasets" step (P13: every TUI action is also a CLI command, §12).
    const documents = flags(args, "doc").map((f) => resolve(f));
    const datasets = flags(args, "dataset").map((f) => resolve(f));
    const missing = [...documents, ...datasets].filter((f) => !existsSync(f));
    if (missing.length) {
      out(`${C.red("missing")} ${missing.join(", ")}`);
      return 2;
    }
    const p = await client.post<ProjectSummary>("/projects", {
      ...input,
      ...(documents.length ? { documents } : {}),
      ...(datasets.length ? { datasets } : {}),
    });
    out(`${C.green("created")} ${p.id} (${p.name}) · ${documents.length} documents · ${datasets.length} datasets`);
    if (has(args, "start")) {
      const r = await client.post<{ phase: string }>(`/projects/${p.id}/start`, {});
      out(`${C.green("started")} phase ${r.phase} — follow with: virtualpod tail ${p.id} --plain`);
    }
    return 0;
  },
});

register("task", {
  usage: "task run <card.yaml> --project <id> [--agent <id>]",
  summary: "run one task card end to end (M1)",
  async run({ client, args, out }) {
    const [sub, file] = args;
    const project = flag(args, "project");
    if (sub !== "run" || !file || !project) {
      out("usage: virtualpod task run <card.yaml> --project <id> [--agent <id>]");
      return 2;
    }
    const agent = flag(args, "agent");
    const events = await client.events(project, 0, 1);
    const after = (await client.events(project, 0, 50_000)).at(-1)?.seq ?? events.at(-1)?.seq ?? 0;
    const started = await client.post<{ taskId: string }>(`/projects/${project}/tasks/run`, {
      yaml: readFileSync(file, "utf8"),
      ...(agent ? { agentId: agent } : {}),
    });
    out(`${C.dim("started")} ${started.taskId}`);
    const ac = new AbortController();
    let code = 1;
    await client.follow(
      project,
      after,
      (ev) => {
        const line = plainLine(ev);
        if (line) out(line);
        if (ev.type === "task.stage_changed" && ev.taskId === started.taskId) {
          const to = (ev.payload as { to: string }).to;
          if (to === "done" || to === "blocked" || to === "canceled") {
            code = to === "done" ? 0 : 1;
            ac.abort();
          }
        }
      },
      { signal: ac.signal },
    );
    return code;
  },
});

register("tail", {
  usage: "tail <project> [--plain] [--after <seq>]",
  summary: "stream a project's events as plain lines (screen-reader friendly)",
  async run({ client, args, out }) {
    const want = args[0];
    if (!want) {
      out("usage: virtualpod tail <project> [--plain] [--after <seq>]");
      return 2;
    }
    // Accept a project name as well as its id.
    const all = await client.get<ProjectSummary[]>("/projects");
    const project = all.find((p) => p.id === want || p.name === want)?.id ?? want;
    // Plain when asked, when NO_COLOR is set, or when stdout is not a terminal (piped to a screen reader / file).
    const plain = args.includes("--plain") || !!process.env.NO_COLOR || !process.stdout.isTTY;
    await client.follow(project, Number(flag(args, "after") ?? 0), (ev) => {
      const line = plainLine(ev, { plain });
      if (line) out(line);
    });
    return 0;
  },
});
