// Supervisor (TA §20.2; plan P11-09): a mostly rule-based daemon service. Each tick reads what happened since its
// cursor (events table) plus current state (agents, tasks, a2a threads) and runs six detectors, each with its own
// action ladder. Actions go through a port the daemon implements (steer / restart / pause / approvals / notify),
// so the rules are testable without processes. Escalation state is persisted (project input `supervisor`), so a
// daemon restart does not reset the ladder.
//
// | Detector    | Rule (defaults)                                        | Ladder                                        |
// | loop        | worker LoopGuard alert (same call 3×/10 turns, error 3×)| debugging mode → ask_advisor → human          |
// | stall       | working, no event for 10 min                            | ping → restart worker                         |
// | token burn  | task spend > 2× median per finished task, and > $0.25  | pause agent + budget_limit approval           |
// | chatter     | > 20 messages in one a2a thread                         | architect decides; DMs frozen (router cap)    |
// | scope creep | 3 write refusals on one task (leases / allowed paths)   | notify the Scrum Master: re-scope?            |
// | drift       | merged diff touches files outside the task's paths      | flag in review                                |
import { globCovers } from "@agileforge/shared";
import { requestApproval } from "./approvals.ts";
import type { ProjectRuntime } from "./hub.ts";
import { parseTaskCard, writablePaths } from "./task-card.ts";
import { readProjectInput, writeProjectInput } from "./team.ts";

export interface SupervisorActions {
  steer(agentId: string, text: string): Promise<boolean>;
  restart(agentId: string): Promise<void>;
  pause(agentId: string): Promise<boolean>;
}

export interface SupervisorConfig {
  stallMs: number;
  burnFactor: number;
  /** Spending less than this on a task is never an alarm: twice the median of cheap tasks is still cheap. */
  burnFloorUsd: number;
  chatterMessages: number;
  scopeRefusals: number;
}

export const DEFAULT_SUPERVISOR: SupervisorConfig = {
  stallMs: 10 * 60_000,
  burnFactor: 2,
  burnFloorUsd: 0.25,
  chatterMessages: 20,
  scopeRefusals: 3,
};

export interface Finding {
  detector: "loop" | "stall" | "token_burn" | "chatter" | "scope_creep" | "drift";
  agentId: string | null;
  taskId: string | null;
  action: string;
  message: string;
}

interface State {
  cursor: number;
  // `${agentId}|${taskId}` → ladder step taken and when (older states stored a bare step per agent)
  loop: Record<string, number | { step: number; at: number }>;
  stall: Record<string, { at: number; step: number }>; // agentId → last stall action
  done: string[]; // one-shot keys already acted on (burn:T-1, chatter:thread, scope:T-1, drift:T-1)
}

/** A loop alert inside this window after the last step is the same loop still being handled: no climb. */
export const LOOP_STEP_GAP_MS = 120_000;

interface EventRow {
  seq: number;
  type: string;
  agent_id: string | null;
  task_id: string | null;
  payload_json: string;
  ts: number;
}

const SM_ROLE = "scrum_master";

export async function superviseTick(
  rt: ProjectRuntime,
  act: SupervisorActions,
  now = Date.now(),
  cfg: SupervisorConfig = DEFAULT_SUPERVISOR,
): Promise<Finding[]> {
  const st = readProjectInput<State>(rt, "supervisor", { cursor: 0, loop: {}, stall: {}, done: [] });
  const done = new Set(st.done);
  const out: Finding[] = [];
  const once = (key: string) => (done.has(key) ? false : (done.add(key), true));
  const events = rt.store.all<EventRow>(
    "SELECT seq, type, agent_id, task_id, payload_json, ts FROM events WHERE project_id=$p AND seq > $c ORDER BY seq",
    { p: rt.id, c: st.cursor },
  );
  const payload = (e: EventRow) => JSON.parse(e.payload_json) as Record<string, unknown>;
  const agentsByRole = (role: string) => rt.repos.agents.where({ project_id: rt.id }).filter((a) => a.role === role);

  // 1. loop — the worker's LoopGuard raised it; climb the ladder one step per alert.
  for (const e of events) {
    if (e.type !== "supervisor.alert" || !e.agent_id) continue;
    const p = payload(e);
    if (p.detector !== "loop" || p.action) continue; // our own alerts carry `action`
    // Per agent AND task (a new task starts at the bottom), and one step per LOOP_STEP_GAP_MS: the guard often
    // fires several alerts in a burst, which used to climb debugging → advisor → human within seconds, before the
    // agent had read the first nudge (live run).
    const key = `${e.agent_id}|${e.task_id ?? "-"}`;
    const prevRaw = st.loop[key];
    const prev = typeof prevRaw === "number" ? { step: prevRaw, at: 0 } : prevRaw;
    const at = e.ts ?? Date.now();
    if (prev && at - prev.at < LOOP_STEP_GAP_MS) continue;
    const step = (prev?.step ?? 0) + 1;
    st.loop[key] = { step, at };
    const why = String(p.message ?? "");
    if (step === 1) {
      await act.steer(
        e.agent_id,
        `[supervisor] You are repeating yourself: ${why}. Switch to DEBUGGING: stop retrying the same thing, state a ` +
          "hypothesis for the failure, run the smallest check that tests it, then change approach.",
      );
      out.push(f("loop", e, "debugging", `${e.agent_id}: ${why}`));
    } else if (step === 2) {
      await act.steer(
        e.agent_id,
        `[supervisor] Still looping: ${why}. Call ask_advisor (topic debugging) now with the exact error and the files involved.`,
      );
      out.push(f("loop", e, "advisor", `${e.agent_id}: ${why}`));
    } else if (once(`loop-human:${e.agent_id}:${e.task_id ?? "-"}`)) {
      requestApproval(rt, {
        kind: "custom_guidance",
        title: `${e.agent_id} is stuck in a loop${e.task_id ? ` on ${e.task_id}` : ""}`,
        payload: {
          why: `Debugging mode and the advisor did not break it: ${why}`,
          ...(e.task_id ? { taskId: e.task_id } : {}),
        },
        agentId: e.agent_id,
        dedupeKey: `loop:${e.agent_id}:${e.task_id ?? "-"}`,
      });
      out.push(f("loop", e, "human", `${e.agent_id}: ${why}`));
    }
  }

  // 2. stall — a working agent that has been silent for stallMs: ping, then restart from its last cursor.
  for (const a of rt.repos.agents.where({ project_id: rt.id })) {
    if (a.status !== "working") {
      delete st.stall[a.id];
      continue;
    }
    const last =
      rt.store.get<{ ts: number }>("SELECT MAX(ts) AS ts FROM events WHERE project_id=$p AND agent_id=$a", {
        p: rt.id,
        a: a.id,
      })?.ts ?? 0;
    const prev = st.stall[a.id];
    if (prev && last > prev.at) delete st.stall[a.id]; // it moved since we acted: reset the ladder
    if (now - last < cfg.stallMs) continue;
    const s = st.stall[a.id];
    if (s && now - s.at < cfg.stallMs) continue; // give the last action time to work
    if (!s) {
      await act.steer(a.id, "[supervisor] No activity for a while — report status or continue the task.");
      st.stall[a.id] = { at: now, step: 1 };
      out.push({
        detector: "stall",
        agentId: a.id,
        taskId: null,
        action: "ping",
        message: `${a.id} silent ${mins(now - last)}`,
      });
    } else {
      await act.restart(a.id);
      st.stall[a.id] = { at: now, step: s.step + 1 };
      out.push({
        detector: "stall",
        agentId: a.id,
        taskId: null,
        action: "restart",
        message: `${a.id} still silent; worker restarted`,
      });
    }
  }

  // 3. token burn — spend on the running task vs the median of finished tasks.
  const spend = (taskId: string) =>
    rt.store.get<{ usd: number | null }>(
      "SELECT SUM(json_extract(payload_json,'$.costUsd')) AS usd FROM events WHERE project_id=$p AND task_id=$t AND type='llm.usage'",
      { p: rt.id, t: taskId },
    )?.usd ?? 0;
  const tasks = rt.repos.tasks.where({ project_id: rt.id });
  const finished = tasks
    .filter((t) => t.stage === "done")
    .map((t) => spend(t.id))
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
  const median = finished.length ? finished[Math.floor((finished.length - 1) / 2)]! : 0;
  if (median > 0)
    for (const t of tasks.filter((x) => x.stage === "working" && x.assigned_agent_id)) {
      const usd = spend(t.id);
      if (usd <= Math.max(cfg.burnFactor * median, cfg.burnFloorUsd) || !once(`burn:${t.id}`)) continue;
      await act.pause(t.assigned_agent_id!);
      requestApproval(rt, {
        kind: "budget_limit",
        title: `${t.id} spent $${usd.toFixed(2)} — ${(usd / median).toFixed(1)}× the median task`,
        payload: {
          why: "This task costs much more than the others, so the agent was paused. Approve to let it continue, or say what it should do differently. Declining keeps it paused.",
          taskId: t.id,
        },
        agentId: t.assigned_agent_id,
        dedupeKey: `burn:${t.id}`,
      });
      out.push({
        detector: "token_burn",
        agentId: t.assigned_agent_id,
        taskId: t.id,
        action: "pause+budget_limit",
        message: `$${usd.toFixed(2)} vs median $${median.toFixed(2)}`,
      });
    }

  // 4. chatter — a thread past the message cap: the architect decides, the pair's DMs stay frozen (router cap).
  for (const th of rt.store.all<{ task_id: string; sender: string; receiver: string; n: number }>(
    "SELECT task_id, sender, receiver, json_array_length(messages_json) AS n FROM a2a_tasks WHERE project_id=$p",
    { p: rt.id },
  )) {
    if (th.n <= cfg.chatterMessages || th.receiver === "meeting-room" || !once(`chatter:${th.task_id}`)) continue;
    for (const arch of agentsByRole("architect"))
      await act.steer(
        arch.id,
        `[supervisor] ${th.sender} and ${th.receiver} exchanged ${th.n} messages on ${th.task_id} without settling it. Decide it and tell them.`,
      );
    out.push({
      detector: "chatter",
      agentId: th.sender,
      taskId: null,
      action: "architect",
      message: `${th.sender}↔${th.receiver}: ${th.n} messages`,
    });
  }

  // 5. scope creep — repeated write refusals on one task.
  const refusals = new Map<string, { n: number; agent: string | null }>();
  for (const t of tasks) {
    const n =
      rt.store.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM events WHERE project_id=$p AND task_id=$t AND type='tool.denied' AND (payload_json LIKE '%allowed paths%' OR payload_json LIKE '%lease%')",
        { p: rt.id, t: t.id },
      )?.n ?? 0;
    if (n >= cfg.scopeRefusals) refusals.set(t.id, { n, agent: t.assigned_agent_id });
  }
  for (const [taskId, r] of refusals) {
    if (!once(`scope:${taskId}`)) continue;
    for (const sm of agentsByRole(SM_ROLE))
      await act.steer(
        sm.id,
        `[supervisor] ${taskId}: ${r.n} edits refused outside its paths — the task may need re-scoping.`,
      );
    rt.tx(() =>
      rt.emit({
        type: "agent.message",
        taskId,
        payload: {
          from: "supervisor",
          to: "sm",
          kind: "scope_creep",
          body: `${taskId}: ${r.n} write refusals — re-scope?`,
        },
      }),
    );
    out.push({ detector: "scope_creep", agentId: r.agent, taskId, action: "notify_sm", message: `${r.n} refusals` });
  }

  // 6. drift — a merged task whose diff left its paths: flagged for the sprint review.
  const flags = readProjectInput<Array<{ taskId: string; files: string[] }>>(rt, "review_flags", []);
  for (const e of events) {
    if (e.type !== "git.merged" || !e.task_id || !once(`drift:${e.task_id}`)) continue;
    const t = rt.repos.tasks.get(e.task_id);
    const globs = taskPaths(t?.spec_yaml);
    if (!globs.length) continue;
    const files = changedFiles(rt, e.task_id);
    const outside = files.filter((file) => !globs.some((g) => globCovers(g, file)));
    if (!outside.length) continue;
    flags.push({ taskId: e.task_id, files: outside });
    out.push({
      detector: "drift",
      agentId: e.agent_id,
      taskId: e.task_id,
      action: "flag_review",
      message: `outside its paths: ${outside.slice(0, 5).join(", ")}`,
    });
  }
  writeProjectInput(rt, "review_flags", flags);

  st.cursor = events.at(-1)?.seq ?? st.cursor;
  st.done = [...done].slice(-2000);
  writeProjectInput(rt, "supervisor", st);
  if (out.length)
    rt.tx(() => {
      for (const x of out)
        rt.emit({
          type: "supervisor.alert",
          ...(x.agentId ? { agentId: x.agentId } : {}),
          ...(x.taskId ? { taskId: x.taskId } : {}),
          payload: {
            detector: x.detector,
            severity: x.action === "human" || x.action === "restart" ? "critical" : "warn",
            message: x.message,
            action: x.action,
          },
        });
    });
  return out;
}

const f = (detector: Finding["detector"], e: EventRow, action: string, message: string): Finding => ({
  detector,
  agentId: e.agent_id,
  taskId: e.task_id,
  action,
  message,
});
const mins = (ms: number) => `${Math.round(ms / 60_000)} min`;

/** What the task may write — the same writablePaths the worker enforces (live run: test files and conftest.py the
 * task was allowed to write were flagged as drift). Regex fallback for specs that do not parse as a card. */
export function taskPaths(spec: string | undefined): string[] {
  try {
    return writablePaths(parseTaskCard(spec ?? ""));
  } catch {}
  const m =
    /allowed_paths:\s*\n((?:\s*-\s*.+\n?)+)/.exec(spec ?? "") ?? /allowed_paths:\s*\[([^\]]*)\]/.exec(spec ?? "");
  if (!m) return [];
  return m[1]!
    .split(/[\n,]/)
    .map((s) =>
      s
        .replace(/^\s*-\s*/, "")
        .trim()
        .replace(/^["']|["']$/g, ""),
    )
    .filter(Boolean);
}

/** Files of the task's commits on integrated (Task: trailer). */
function changedFiles(rt: ProjectRuntime, taskId: string): string[] {
  const p = Bun.spawnSync(["git", "log", "integrated", `--grep=^Task: ${taskId}$`, "--name-only", "--format="], {
    windowsHide: true,
    cwd: rt.project.repo_path,
    stdout: "pipe",
  });
  return [
    ...new Set(
      p.stdout
        .toString()
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}
