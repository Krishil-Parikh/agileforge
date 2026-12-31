// SprintActive / SprintReview / Retro phase runners (plan P9-12; TA Â§16.3, Â§16.7). SprintActive: QA-first
// acceptance tasks (one per uncovered REQ), dispatch of ready tasks within the scheduler batch (Â§16.2/16.3),
// standup ceremony on the k-merges/t-minutes rule (Â§16.7) with the standup_complete checkpoint, and exit on
// all-done or timebox. SprintReview: demo/verdict ceremony â†’ review.md. Retro: ceremony â†’ retro.md + team
// agreements (fed to prompts via project_inputs) + backlog grooming note, then next sprint or verification.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  agreementsPrompt,
  type Backlog,
  flattenTasks,
  Meeting,
  type Retro,
  RetroRound,
  type ReviewTask,
  renderRetroMd,
  runReview,
  runStandup,
  standupDue,
} from "@agileforge/agile";
import { extractReqIds, getDoc } from "@agileforge/docs";
import type { LLMClient } from "@agileforge/llm";
import { buildDag, parallelBatch, readySet } from "@agileforge/scheduler";
import { ceremony } from "./ceremony.ts";
import { takeCheckpoint } from "./checkpoint-service.ts";
import { runContractReview } from "./contract-review.ts";
import { docsFs } from "./docs-phase.ts";
import type { ProjectRuntime } from "./hub.ts";
import { RuntimeMeetingHost, seatParticipant } from "./kickoff.ts";
import type { PhaseOutcome, PhaseRunner } from "./lifecycle.ts";
import { degradedModes } from "./preflight.ts";
import { type AgentHost, ensureDeveloper, runSingleTask, setStage } from "./single-task.ts";
import { sprintHistory } from "./sprints.ts";
import { parseTaskCard, taskCardYaml, writablePaths } from "./task-card.ts";
import { readProjectInput, type TeamProposal, writeProjectInput } from "./team.ts";

export interface SprintRunDeps {
  llm: LLMClient;
  host: AgentHost;
  sprintDays?: number;
  standupEveryMerges?: number;
  onSettled?: (rt: ProjectRuntime) => void;
}

const dispatched = new Map<string, Set<string>>();

/** Contract reviews per project, keyed `${contractId}:${agentId}` (one review per contract version + consumer). */
const reviews = new Map<string, { live: Map<string, string>; done: Set<string> }>();

/**
 * A free developer for a task (P10-15): never one already running a task or a contract review (two tasks in one
 * worktree would clobber each other), preferring the seat whose lane matches the card, then a fullstack seat.
 * Null when every developer is busy — the task waits for the next tick.
 */
export function seatFor(proposal: TeamProposal | null, lane: string, busy: Set<string>): string | null {
  const seats = (proposal?.roster.seats ?? []).filter((s) => s.role === "developer");
  if (!seats.length) return busy.has("dev-01") ? null : "dev-01";
  const free = seats.filter((s) => !busy.has(s.id));
  return (free.find((s) => s.lane === lane) ?? free.find((s) => s.lane === "fullstack") ?? free[0])?.id ?? null;
}

const writeFileTo = (rt: ProjectRuntime, relPath: string, content: string): void => {
  const to = join(rt.project.repo_path, relPath);
  mkdirSync(join(to, ".."), { recursive: true });
  writeFileSync(to, content, "utf8");
};

const currentSprint = (rt: ProjectRuntime, statuses: string[]) =>
  rt.repos.sprints
    .where({ project_id: rt.id })
    .filter((s) => statuses.includes(s.status))
    .sort((a, b) => a.number - b.number)[0] ?? null;

export function sprintActiveRunner(deps: SprintRunDeps): PhaseRunner {
  return {
    phase: "sprint_active",
    async run({ rt, signal }): Promise<PhaseOutcome> {
      const sprint = currentSprint(rt, ["planned", "active"]);
      if (!sprint) return { detail: "no open sprint" };
      if (!sprint.started_at)
        rt.tx(() =>
          rt.store.run("UPDATE sprints SET status='active', started_at=$t WHERE id=$s", {
            t: Date.now(),
            s: sprint.id,
          }),
        );
      const proposal = readProjectInput<TeamProposal | null>(rt, "team_proposal", null);
      const maxParallel = proposal?.roster.maxParallel ?? 1;
      const mine = dispatched.get(rt.id) ?? new Set<string>();
      dispatched.set(rt.id, mine);
      let tasks = rt.repos.tasks
        .where({ project_id: rt.id, sprint_id: sprint.id })
        .map((row) => ({ row, card: safeCard(row.spec_yaml, row.id, row.title, row.lane) }));

      // Exit conditions first: everything settled, or the timebox (Â§16.7 review trigger).
      const isSettled = (s: string) => s === "done" || s === "canceled";
      const allDone = tasks.length > 0 && tasks.every((x) => isSettled(x.row.stage));
      const days = deps.sprintDays ?? 3;
      const timebox = Date.now() - (sprint.started_at ?? Date.now()) > days * 86_400_000;
      if (allDone || timebox) {
        rt.tx(() => rt.store.run("UPDATE sprints SET status='review' WHERE id=$s", { s: sprint.id }));
        mine.clear();
        return { next: "sprint_review", detail: allDone ? "all tasks settled" : "timebox reached" };
      }

      // QA-first: every sprint REQ without a qa-lane task gets one (acceptance tests before dev merges).
      const prdText = getDoc(docsFs(rt), "PRD.md") ?? "";
      const sprintReqs = [...new Set(tasks.flatMap((x) => x.card.req_ids))];
      for (const req of sprintReqs) {
        if (tasks.some((x) => x.card.lane === "qa" && x.card.req_ids.includes(req))) continue;
        const num = req.replace(/\D/g, "").padStart(3, "0");
        const id = `T-9${num.slice(1)}`;
        if (rt.repos.tasks.get(id)) continue;
        // After the implementing dev task (green on merge; strict red-first acceptance is P11's verifier).
        const owner = tasks.find((x) => x.card.lane !== "qa" && x.card.req_ids.includes(req));
        const card = {
          id,
          title: `Acceptance tests for ${req}`,
          req_ids: [req],
          lane: "qa" as const,
          depends_on: owner ? [owner.row.id] : [],
          contracts: [],
          allowed_paths: ["qa/acceptance/**"],
          acceptance: [`${req} covered by named tests in qa/acceptance/`],
          estimate: "S" as const,
        };
        rt.tx(() =>
          rt.repos.tasks.insert({
            id,
            project_id: rt.id,
            sprint_id: sprint.id,
            title: card.title,
            spec_yaml: taskCardYaml(card),
            lane: "qa",
            stage: "working_queued",
            assigned_agent_id: null,
            branch: null,
            merge_sha: null,
            attempts: 0,
            created_at: Date.now(),
            updated_at: Date.now(),
          }),
        );
        tasks = [...tasks, { row: rt.repos.tasks.require(id), card }];
      }

      // Dispatch within the scheduler's parallel batch, capped by the roster. The DAG spans ALL tasks
      // (cross-sprint dependencies stay satisfied); only current-sprint tasks are dispatchable.
      tasks = tasks.filter((x) => !isSettled(x.row.stage) || mine.has(x.row.id) || x.row.stage === "done");
      const allCards = rt.repos.tasks
        .where({ project_id: rt.id })
        .map((row) => ({ row, card: safeCard(row.spec_yaml, row.id, row.title, row.lane) }));
      const sprintIds = new Set(tasks.map((x) => x.row.id));
      const dag = buildDag(
        allCards.map((x) => ({
          id: x.row.id,
          depends_on: x.card.depends_on,
          allowed_paths: writablePaths(x.card),
          contracts: x.card.contracts,
        })),
      );
      const state = new Map(allCards.map((x) => [x.row.id, x.row.stage as never]));
      const running = tasks.filter((x) => ["working", "merging", "qa_testing"].includes(x.row.stage)).length;
      // The parallel gate (§16.3): DAG-ready tasks with disjoint paths AND agreed shared contracts start;
      // the human's reserved slot lets one human-flagged task exceed maxParallel (never queue behind agents).
      const { ContractLedger } = await import("@agileforge/contracts");
      const ledger = new ContractLedger(rt.store);
      const contractState = (id: string): Record<string, string> => {
        const card = allCards.find((x) => x.row.id === id)?.card;
        const out: Record<string, string> = {};
        for (const name of card?.contracts ?? []) out[name] = ledger.isAgreed(rt.id, name) ? "agreed" : "proposed";
        return out;
      };
      const humanReserved = tasks.some((x) => x.card.acceptance.some((a) => a.startsWith("human:")));
      const inFlight = allCards
        .filter((x) => ["working", "merging", "qa_testing"].includes(x.row.stage))
        .map((x) => x.row.id);
      const fresh = parallelBatch(dag, readySet(dag, state), contractState, inFlight).filter(
        (id) => sprintIds.has(id) && !mine.has(id) && state.get(id) === "working_queued",
      );
      const cap = Math.max(0, maxParallel - running) + (humanReserved && running >= maxParallel ? 1 : 0);
      const rv = reviews.get(rt.id) ?? { live: new Map<string, string>(), done: new Set<string>() };
      reviews.set(rt.id, rv);
      const busy = new Set<string>([
        ...allCards
          .filter((x) => x.row.assigned_agent_id && ["working", "merging", "qa_testing"].includes(x.row.stage))
          .map((x) => x.row.assigned_agent_id!),
        ...rv.live.values(),
      ]);

      // Contract sync (TA §16.7): a ready task held back only by a PROPOSED shared contract brings its consumer
      // in to review it now, so the pair can run in parallel once it is agreed (instead of one after the other).
      for (const id of readySet(dag, state)) {
        if (fresh.includes(id) || !sprintIds.has(id) || mine.has(id) || state.get(id) !== "working_queued") continue;
        const entry = tasks.find((x) => x.row.id === id);
        if (!entry || entry.card.lane === "qa") continue;
        for (const name of entry.card.contracts) {
          const c = ledger.latest(rt.id, name);
          if (!c || c.status !== "proposed") continue;
          const agentId = seatFor(proposal, entry.card.lane, new Set([...busy, c.ownerAgentId]));
          if (!agentId) continue;
          const key = `${c.id}:${agentId}`;
          if (rv.live.has(key) || rv.done.has(key)) continue;
          rv.live.set(key, agentId);
          busy.add(agentId);
          void runContractReview(rt, deps.host, {
            agentId,
            card: entry.card,
            contract: { id: c.id, name: c.name, version: c.version, ownerAgentId: c.ownerAgentId },
            ...(signal ? { signal } : {}),
          })
            .catch(() => undefined)
            .finally(() => {
              rv.live.delete(key);
              rv.done.add(key);
              deps.onSettled?.(rt);
            });
        }
      }

      for (const id of fresh.slice(0, cap)) {
        const entry = tasks.find((x) => x.row.id === id)!;
        const agentId = entry.card.lane === "qa" ? "qa-01" : seatFor(proposal, entry.card.lane, busy);
        if (!agentId) continue; // every developer is busy: try again next tick
        busy.add(agentId);
        mine.add(id);
        // Record the assignee now: the busy set of the next tick reads it (sprint rows start unassigned).
        ensureDeveloper(rt, agentId, entry.card.lane);
        rt.tx(() => rt.repos.tasks.update(id, { assigned_agent_id: agentId, updated_at: Date.now() }));
        setStage(rt, id, "working");
        void runSingleTask(rt, entry.card, deps.host, { agentId, ...(signal ? { signal } : {}) })
          // Never swallow a dispatch failure: block the task with the error so it is visible and retryable.
          .catch((e) =>
            setStage(rt, id, "blocked", `dispatch failed: ${String(e instanceof Error ? e.message : e).slice(0, 300)}`),
          )
          .finally(() => {
            mine.delete(id);
            deps.onSettled?.(rt);
          });
      }

      // Standup trigger (Â§16.7): k merges or t minutes since the last one.
      const doneCount = tasks.filter((x) => x.row.stage === "done").length;
      const last = readProjectInput<{ at: number; merges: number; number: number } | null>(rt, "standup_state", null);
      if (standupDue(last, { at: Date.now(), merges: doneCount }, { everyMerges: deps.standupEveryMerges })) {
        const n = (last?.number ?? 0) + 1;
        const cid = `standup-${sprint.number}-${n}`;
        const chairSeat = proposal?.roster.seats.find((s) => s.role === "scrum_master") ?? proposal?.roster.seats[0];
        const host = new RuntimeMeetingHost(rt, cid, cid, deps.llm, signal);
        const m = new Meeting(host, {
          id: cid,
          kind: "standup",
          contextId: cid,
          chair: seatParticipant(
            chairSeat ?? { id: "sm-01", role: "scrum_master", displayName: "SM", modelProfile: "cheap", lane: null },
            rt.project.name,
          ),
          participants: (proposal?.roster.seats ?? [])
            .filter((s) => s.id !== (chairSeat?.id ?? "sm-01"))
            .map((s) => seatParticipant(s, rt.project.name)),
        });
        const res = await runStandup(m, {
          sprint: sprint.number,
          number: n,
          mergedSince: tasks.filter((x) => x.row.stage === "done").map((x) => `${x.row.id} ${x.row.title}`),
          mine: (agentId) =>
            tasks
              .filter((x) => x.row.assigned_agent_id === agentId)
              .map((x) => `${x.row.id} ${x.row.title} (${x.row.stage})`)
              .join("\n"),
          ...(last?.number ? { lastStandup: previousStandup(rt, sprint.number, last.number) } : {}),
          write: (path, content) => writeFileTo(rt, path, content),
          render: ceremony,
        });
        writeProjectInput(rt, "standup_state", { at: Date.now(), merges: doneCount, number: n });
        await takeCheckpoint(rt, "standup_complete", res.path).catch(() => undefined);
      }
      // No self-nudge here: the runner is woken by task / contract-review settlement and ledger changes. (A nudge
      // from inside its own run re-runs it once the run ends — doing that unconditionally loops forever.)
      return {
        detail: `${running}/${tasks.length} tasks dispatched, ${doneCount} done (velocity ${sprintHistory(rt).length})`,
      };
    },
  };
}

function safeCard(specYaml: string, id: string, title: string, lane: string | null) {
  try {
    return parseTaskCard(specYaml);
  } catch {
    return {
      id,
      title,
      req_ids: [],
      lane: (lane ?? "fullstack") as "fullstack",
      depends_on: [],
      contracts: [],
      allowed_paths: ["**"],
      acceptance: [title],
      estimate: "M" as const,
    };
  }
}

export function sprintReviewRunner(deps: SprintRunDeps): PhaseRunner {
  return {
    phase: "sprint_review",
    async run({ rt, signal }): Promise<PhaseOutcome> {
      const sprint = currentSprint(rt, ["review", "active", "planned"]);
      if (!sprint) return { next: "retro", detail: "nothing to review" };
      const proposal = readProjectInput<TeamProposal | null>(rt, "team_proposal", null);
      const rows = rt.repos.tasks.where({ project_id: rt.id, sprint_id: sprint.id });
      const tasks: ReviewTask[] = rows.map((t) => {
        const c = safeCard(t.spec_yaml, t.id, t.title, t.lane);
        return {
          id: t.id,
          title: t.title,
          reqIds: c.req_ids,
          status: t.stage === "done" ? "done" : "unfinished",
          demo: c.acceptance[0],
        };
      });
      const prdText = getDoc(docsFs(rt), "PRD.md") ?? "";
      const cid = `review-${sprint.number}`;
      const host = new RuntimeMeetingHost(rt, cid, cid, deps.llm, signal);
      const chairSeat = proposal?.roster.seats.find((s) => s.role === "scrum_master") ?? proposal?.roster.seats[0];
      const m = new Meeting(host, {
        id: cid,
        kind: "review",
        contextId: cid,
        chair: seatParticipant(
          chairSeat ?? { id: "sm-01", role: "scrum_master", displayName: "SM", modelProfile: "cheap", lane: null },
          rt.project.name,
        ),
        participants: (proposal?.roster.seats ?? [])
          .filter((s) => s.role !== "qa" && s.id !== (chairSeat?.id ?? ""))
          .map((s) => seatParticipant(s, rt.project.name)),
      });
      await runReview(m, {
        sprint: sprint.number,
        tasks,
        prdReqIds: extractReqIds(prdText),
        degraded: degradedModes(rt),
        write: (path, content) => writeFileTo(rt, path, content),
        render: ceremony,
      });
      return { next: "retro", detail: `reviewed ${tasks.length} tasks` };
    },
  };
}

/** What one member said in the retro, as the meeting room shows it. */
function retroTurnText(r: Retro): string {
  const part = (label: string, items: string[]) => (items.length ? [`${label}: ${items.join("; ")}`] : []);
  const lines = [
    ...part("Went well", r.wentWell),
    ...part("Went badly", r.wentBadly),
    ...part("We agree to", r.agreements),
  ];
  return lines.join("\n") || "Nothing to add.";
}

export function retroRunner(deps: SprintRunDeps): PhaseRunner {
  return {
    phase: "retro",
    async run({ rt, signal }): Promise<PhaseOutcome> {
      const sprint = rt.store.get<{ id: string; number: number }>(
        "SELECT id, number FROM sprints WHERE project_id=$p ORDER BY number DESC LIMIT 1",
        { p: rt.id },
      );
      if (!sprint) return { next: "verifying", detail: "no sprint" };
      const proposal = readProjectInput<TeamProposal | null>(rt, "team_proposal", null);
      const cid = `retro-${sprint.number}`;
      const host = new RuntimeMeetingHost(rt, cid, cid, deps.llm, signal);
      const rounds: Record<string, Retro> = {};
      rt.tx(() =>
        rt.emit({
          type: "meeting.started",
          payload: { meetingId: cid, kind: "retro", participants: (proposal?.roster.seats ?? []).map((s) => s.id) },
        }),
      );
      for (const s of proposal?.roster.seats ?? []) {
        const pr = seatParticipant(s, rt.project.name);
        const prompt = ceremony("retro", {
          sprint: String(sprint.number),
          facts: `${sprint.number} sprints' worth of turns`,
          standup: "(see standup files)",
        });
        const said = (await host.structured(pr, { prompt, purpose: "retro" }, RetroRound)) as Retro;
        rounds[s.id] = said;
        rt.tx(() =>
          rt.emit({
            type: "meeting.turn",
            agentId: s.id,
            payload: { meetingId: cid, round: 1, text: retroTurnText(said) },
          }),
        );
      }
      const md = renderRetroMd(
        sprint.number,
        new Date().toISOString(),
        rounds,
        Object.fromEntries((proposal?.roster.seats ?? []).map((s) => [s.id, s.displayName])),
      );
      const summaryPath = `.team-memory/sprints/sprint-${String(sprint.number).padStart(2, "0")}/retro.md`;
      writeFileTo(rt, summaryPath, md);
      rt.tx(() => rt.emit({ type: "meeting.ended", payload: { meetingId: cid, summaryPath } }));
      const agreements = agreementsPrompt(rounds);
      if (agreements) writeProjectInput(rt, "team_agreements", agreements);
      rt.tx(() =>
        rt.store.run("UPDATE sprints SET status='completed', completed_at=$t WHERE id=$s", {
          t: Date.now(),
          s: sprint.id,
        }),
      );
      await takeCheckpoint(rt, "sprint_retro_complete", `Retro sprint ${sprint.number}`).catch(() => undefined);
      // Remaining work = backlog tasks not yet settled (next sprints materialize their own rows).
      const backlogRaw = readProjectInput<Backlog | null>(rt, "backlog", null);
      const settled = new Set(
        rt.repos.tasks
          .where({ project_id: rt.id })
          .filter((x) => ["done", "canceled"].includes(x.stage))
          .map((x) => x.id),
      );
      const remaining = (backlogRaw ? flattenTasks(backlogRaw) : []).filter(
        (x) => !settled.has(x.id) && x.lane !== "qa",
      ).length;
      return {
        next: remaining ? "sprint_planning" : "verifying",
        detail: remaining
          ? `${remaining} backlog tasks remain â†’ sprint ${sprint.number + 1}`
          : "backlog empty â†’ verifying",
      };
    },
  };
}

/** The previous standup's summary (same sprint) for the "Your last standup" section. */
function previousStandup(rt: ProjectRuntime, sprint: number, n: number): string {
  try {
    const rel = `.team-memory/sprints/sprint-${String(sprint).padStart(2, "0")}/standups/standup-${n}.md`;
    return readFileSync(join(rt.project.repo_path, rel), "utf8").slice(0, 4000);
  } catch {
    return "(first standup)";
  }
}
