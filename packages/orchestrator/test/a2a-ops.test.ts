// Plan P10-09: INPUT_REQUIRED / AUTH_REQUIRED → approvals; the human's answer continues the work as a new task
// with referenceTaskIds; every task in the chain is recorded in a2a_tasks.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SendTaskOptions, TaskOutcome } from "@agileforge/a2a";
import { assignTask, MAX_HUMAN_ROUNDS, ProjectHub, resolveApproval } from "../src/index.ts";

const runtime = (withAgent = false) => {
  const rt = new ProjectHub(mkdtempSync(join(tmpdir(), "af-a2aops-"))).create({
    name: "a",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  if (withAgent)
    rt.tx(() =>
      rt.repos.agents.insert({
        id: "dev-01",
        project_id: rt.id,
        role: "developer",
        display_name: "dev-01",
        lane: "backend",
        skills_json: "[]",
        model_profile: "dev",
        mode: "development",
        status: "idle",
        a2a_endpoint: null,
        worktree_path: null,
        session_file: "/x",
        session_leaf_id: null,
        tokens_in: 0,
        tokens_cached: 0,
        tokens_out: 0,
        cost_usd: 0,
      }),
    );
  return rt;
};

const message = { kind: "task_assign", from: "daemon", to: "dev-01", taskId: "T-1", body: "T-1: build it" } as const;

/** Fake worker: returns the scripted outcomes in order, assigning task ids a1, a2, … */
function script(outcomes: Array<Omit<TaskOutcome, "taskId">>) {
  const calls: SendTaskOptions[] = [];
  const send = async (o: SendTaskOptions): Promise<TaskOutcome> => {
    calls.push(o);
    const id = `a${calls.length}`;
    o.onTaskId?.(id);
    return { taskId: id, ...outcomes[calls.length - 1]! };
  };
  return { calls, send };
}

/** Resolves the next pending approval as soon as it appears. */
function answer(rt: ReturnType<typeof runtime>, status: "approved" | "rejected", response: Record<string, unknown>) {
  const off = rt.log.subscribe((ev) => {
    if (ev.type !== "approval.requested") return;
    off();
    const id = (ev.payload as { approvalId: string }).approvalId;
    setTimeout(() => resolveApproval(rt, id, { status, response }));
  });
}

test("INPUT_REQUIRED → custom_guidance approval → answer continues as a referenced task", async () => {
  const rt = runtime(true);
  const { calls, send } = script([
    { state: "input_required", text: "Which database?", data: { stopReason: "max_turns" } },
    { state: "completed", text: "done" },
  ]);
  answer(rt, "approved", { text: "Use SQLite." });
  const r = await assignTask(rt, { url: "http://w", contextId: "task-T-1", message, send });

  expect(r.outcome.state).toBe("completed");
  expect(r.chain).toEqual(["a1", "a2"]);
  expect(calls[0]!.referenceTaskIds).toBeUndefined();
  expect(calls[1]!.referenceTaskIds).toEqual(["a1"]);
  expect(calls[1]!.message.body).toContain("SME answer (custom_guidance): Use SQLite.");
  expect(calls[1]!.message.data).toMatchObject({ humanAnswer: { kind: "custom_guidance", guidance: "Use SQLite." } });

  const apr = rt.repos.approvals.require(r.approvals[0]!);
  expect(apr.kind).toBe("custom_guidance");
  expect(apr.agent_id).toBe("dev-01");
  expect(JSON.parse(apr.payload_json)).toMatchObject({ taskId: "T-1", evidence: ["a2a:a1"] });

  const a1 = rt.repos.a2aTasks.require("a1");
  const a2 = rt.repos.a2aTasks.require("a2");
  expect([a1.state, a1.context_id, a1.sender, a1.receiver]).toEqual(["input_required", "task-T-1", "daemon", "dev-01"]);
  expect(JSON.parse(a2.reference_task_ids_json)).toEqual(["a1"]);
  expect(a2.state).toBe("completed");
});

test("AUTH_REQUIRED → privileged_shell; budget stop → budget_limit; a decline leaves the task failed", async () => {
  const rt = runtime();
  const auth = script([{ state: "auth_required", text: "need curl", data: { command: "curl https://x" } }]);
  answer(rt, "rejected", { reason: "no network" });
  const r = await assignTask(rt, { url: "http://w", contextId: "c", message, send: auth.send });
  expect(r.outcome.state).toBe("failed");
  expect(r.outcome.text).toContain("human declined (rejected)");
  expect(auth.calls).toHaveLength(1);
  const apr = rt.repos.approvals.require(r.approvals[0]!);
  expect(apr.kind).toBe("privileged_shell");
  expect(JSON.parse(apr.payload_json).command).toBe("curl https://x");

  const budget = script([
    { state: "input_required", text: "out of budget", data: { stopReason: "budget" } },
    { state: "completed", text: "ok" },
  ]);
  answer(rt, "approved", {});
  const b = await assignTask(rt, { url: "http://w", contextId: "c", message, send: budget.send });
  expect(rt.repos.approvals.require(b.approvals[0]!).kind).toBe("budget_limit");
  expect(budget.calls[1]!.message.body).toContain("Approved. Continue.");
});

test("plain outcomes pass straight through; human rounds are capped", async () => {
  const rt = runtime();
  const ok = script([{ state: "completed", text: "done" }]);
  const r = await assignTask(rt, { url: "http://w", contextId: "c", message, send: ok.send });
  expect(r).toMatchObject({ outcome: { state: "completed" }, chain: ["a1"], approvals: [] });

  const rt2 = runtime();
  const stuck = script(Array.from({ length: 10 }, () => ({ state: "input_required" as const, text: "?" })));
  const off = rt2.log.subscribe((ev) => {
    if (ev.type === "approval.requested")
      setTimeout(() =>
        resolveApproval(rt2, (ev.payload as { approvalId: string }).approvalId, { status: "approved", response: null }),
      );
  });
  const s = await assignTask(rt2, { url: "http://w", contextId: "c", message, send: stuck.send });
  off();
  expect(s.outcome.state).toBe("input_required");
  expect(stuck.calls).toHaveLength(MAX_HUMAN_ROUNDS + 1);
  expect(s.approvals).toHaveLength(MAX_HUMAN_ROUNDS);
});
