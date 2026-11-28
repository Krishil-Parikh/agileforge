// The agent loop (TA §9.2). Adapted from earendil-works/pi@780bf31fca:packages/agent/src/agent-loop.ts `runLoop`:
// inner loop while there are tool calls or steering messages, outer loop for follow-ups, "length" stops fail their
// tool calls instead of running truncated arguments. Changed: pi-ai types → @agileforge/llm types; added the
// middleware chain, before/after hooks (policy, leases), the durable ledger around every tool call, compaction,
// a turn budget, and AgileForge events instead of pi's AgentEvent stream.
import type { EventInput, EventType } from "@agileforge/events";
import {
  Accumulator,
  type ContentPart,
  type LLMClient,
  type Message,
  type Profile,
  type StreamEvent,
} from "@agileforge/llm";
import { isMemoryTool, type TraceWriter } from "@agileforge/shared";
import { invoke, type Tool, type ToolContext, type ToolResult } from "@agileforge/tools";
import { type CompactionConfig, compact, DEFAULT_COMPACTION, needsCompaction } from "./compaction.ts";
import { type Hooks, runAfterTool, runBeforeTool } from "./hooks.ts";
import type { Ledger } from "./ledger.ts";
import { LoopGuard } from "./loop-guard.ts";
import { MiddlewareChain, type TurnRequest } from "./middleware.ts";
import type { MessageQueue } from "./queue.ts";
import type { Session } from "./session.ts";

export type EventSink = (ev: EventInput<EventType>) => void;

export interface LoopDeps {
  llm: LLMClient;
  session: Session;
  ledger: Ledger;
  tools: Tool[];
  chain?: MiddlewareChain;
  hooks?: Hooks;
  queue: MessageQueue;
  sink?: EventSink;
  toolContext: ToolContext;
  profile: Profile;
  attribution: { projectId: string; agentId: string; taskId?: string };
  maxTurns?: number;
  compaction?: CompactionConfig;
  maxOutputTokens?: number;
  /** Awaited at every turn boundary; a paused project/agent blocks here (TA §24.2 "pause after current tool call"). */
  gate?: () => Promise<void>;
  /** Called when a hook answers `ask`; resolves true to run the tool. */
  ask?: (reason: string, call: { tool: string; args: unknown }) => Promise<boolean>;
  /** Full tool-call trace (arguments and complete result); memory/graph/dataset tools are recorded as "memory". */
  tracer?: TraceWriter;
  /**
   * pi's `getFollowUpMessages`: asked when the agent would stop and no follow-ups are queued. Returning messages
   * continues the run with them (the worker nudges a task agent that stopped with nothing committed).
   */
  getFollowUpMessages?: () => Message[] | Promise<Message[]>;
}

export type StopReason = "done" | "max_turns" | "aborted" | "error" | "budget";

export interface LoopResult {
  stopReason: StopReason;
  turns: number;
  finalText: string;
  error?: string;
}

const summarizeArgs = (args: unknown) => {
  const s = JSON.stringify(args ?? {});
  if (!args || typeof args !== "object") return s.slice(0, 120);
  const a = args as Record<string, unknown>;
  return String(a.path ?? a.command ?? a.pattern ?? a.patch ?? s)
    .split("\n")[0]!
    .slice(0, 120);
};

export class AgentLoop {
  private chain: MiddlewareChain;
  private loopGuard = new LoopGuard();
  constructor(private readonly d: LoopDeps) {
    this.chain = d.chain ?? new MiddlewareChain();
  }

  private emit<T extends EventType>(ev: EventInput<T>): void {
    this.d.sink?.({
      agentId: this.d.attribution.agentId,
      taskId: this.d.attribution.taskId ?? null,
      ...ev,
    } as EventInput<EventType>);
  }

  private async buildRequest(turn: number): Promise<{ messages: Message[] }> {
    const base: TurnRequest = {
      stable: [],
      volatile: [],
      messages: this.d.session.messages(),
      turn,
      agentId: this.d.attribution.agentId,
      ...(this.d.attribution.taskId ? { taskId: this.d.attribution.taskId } : {}),
      mode: this.d.session.currentMode(),
    };
    const r = await this.chain.run(base);
    const system: Message[] = [];
    if (r.stable.length)
      system.push({ role: "system", content: [{ type: "text", text: r.stable.join("\n\n") }], cacheBreakpoint: true });
    if (r.volatile.length) system.push({ role: "system", content: [{ type: "text", text: r.volatile.join("\n\n") }] });
    return { messages: [...system, ...r.messages] };
  }

  /** Runs until the model stops calling tools (and no follow-ups are queued), the turn budget, or abort. */
  async run(input: Message[] = [], signal?: AbortSignal): Promise<LoopResult> {
    const maxTurns = this.d.maxTurns ?? 120;
    let pending: Message[] = [...input, ...this.d.queue.takeSteering()];
    let turns = 0;
    let finalText = "";
    const specs = this.d.tools.map((t) => ({ name: t.name, description: t.description, args: t.args }));
    const byName = new Map(this.d.tools.map((t) => [t.name, t]));

    for (;;) {
      let more = true;
      while (more || pending.length) {
        await this.d.gate?.();
        if (signal?.aborted) return { stopReason: "aborted", turns, finalText };
        if (turns >= maxTurns) return { stopReason: "max_turns", turns, finalText };
        for (const m of pending) this.d.session.addMessage(m);
        pending = [];
        const cfg = this.d.compaction ?? DEFAULT_COMPACTION;
        if (needsCompaction(this.d.session.messages(), cfg)) {
          for (const h of this.d.hooks?.beforeCompaction ?? []) await h();
          await compact(this.d.session, this.d.llm, cfg, this.d.attribution).catch(() => false);
        }
        const req = await this.buildRequest(turns);
        turns++;
        const acc = new Accumulator();
        let failure: string | undefined;
        try {
          for await (const ev of this.d.llm.stream({
            profile: this.d.profile,
            messages: req.messages,
            tools: specs,
            ...(this.d.maxOutputTokens ? { maxOutputTokens: this.d.maxOutputTokens } : {}),
            ...(signal ? { signal } : {}),
            attribution: { ...this.d.attribution, purpose: "agent_turn" },
          })) {
            this.forward(ev);
            if (ev.type === "error") {
              failure = `${ev.error.kind}: ${ev.error.message}`;
              if (ev.error.kind === "budget_exceeded") {
                return { stopReason: "budget", turns, finalText, error: failure };
              }
              break;
            }
            acc.push(ev);
          }
        } catch (e) {
          failure = String(e);
        }
        if (failure) return { stopReason: signal?.aborted ? "aborted" : "error", turns, finalText, error: failure };
        const res = acc.result();
        if (res.stopReason === "aborted") return { stopReason: "aborted", turns, finalText };
        this.d.session.addMessage(res.message);
        const text = res.message.content
          .filter((p) => p.type === "text")
          .map((p) => (p as { text: string }).text)
          .join("");
        if (text) finalText = text;
        const calls = res.message.content.filter(
          (p): p is Extract<ContentPart, { type: "tool_call" }> => p.type === "tool_call",
        );
        more = calls.length > 0;
        if (calls.length) {
          const results: ContentPart[] = [];
          for (const call of calls) {
            if (res.stopReason === "max_tokens") {
              results.push({
                type: "tool_result",
                callId: call.id,
                toolName: call.name,
                isError: true,
                content:
                  "Your output was cut off by the token limit, so this tool call's arguments may be truncated. It was not run. Retry with a smaller call.",
              });
              continue;
            }
            results.push(await this.runTool(byName, call, signal));
          }
          this.d.session.addMessage({ role: "tool", content: results });
          // TA §20.2 loop detector: reported to the supervisor, whose ladder acts (debugging → advisor → human).
          const loop = this.loopGuard.recordTurn(
            calls,
            results.filter((r): r is Extract<ContentPart, { type: "tool_result" }> => r.type === "tool_result"),
          );
          if (loop)
            this.emit({
              type: "supervisor.alert",
              payload: {
                detector: "loop",
                severity: "warn",
                message:
                  loop.kind === "repeated_tool_call"
                    ? `${loop.toolName} called ${loop.count}× with the same arguments (${loop.argumentsSummary.slice(0, 160)})`
                    : `${loop.toolName} failed ${loop.count}× with the same error: ${loop.error.slice(0, 160)}`,
              },
            });
        }
        pending = this.d.queue.takeSteering();
      }
      let follow = this.d.queue.takeFollowUps();
      // Agent would stop here. Check for follow-up messages (pi agent-loop.ts, getFollowUpMessages).
      if (!follow.length) follow = (await this.d.getFollowUpMessages?.()) ?? [];
      if (!follow.length) break;
      pending = follow;
    }
    return { stopReason: "done", turns, finalText };
  }

  private forward(ev: StreamEvent): void {
    if (ev.type === "text_delta") this.emit({ type: "agent.text_delta", payload: { text: ev.text } });
    else if (ev.type === "reasoning_delta") this.emit({ type: "agent.thinking_summary", payload: { text: ev.text } });
  }

  private async runTool(
    byName: Map<string, Tool>,
    call: { id: string; name: string; args: unknown },
    signal?: AbortSignal,
  ): Promise<ContentPart> {
    const tool = byName.get(call.name);
    const out = (content: string, isError: boolean): ContentPart => ({
      type: "tool_result",
      callId: call.id,
      toolName: call.name,
      content,
      isError,
    });
    if (!tool) return out(`unknown tool "${call.name}". Available: ${[...byName.keys()].join(", ")}`, true);
    const info = { callId: call.id, tool: call.name, args: call.args, mutates: tool.mutates };
    let decision = await runBeforeTool(this.d.hooks ?? {}, info);
    let approvedBy = "allowed by policy";
    if (decision.action === "ask") {
      approvedBy = "approved by the SME";
      const ok = (await this.d.ask?.(decision.reason, { tool: call.name, args: call.args })) ?? false;
      decision = ok ? { action: "allow" } : { action: "deny", reason: `not approved: ${decision.reason}` };
    }
    if (decision.action === "deny") {
      this.trace(call, Date.now(), 0, { content: `denied: ${decision.reason}`, isError: true }, "denied");
      this.d.ledger.denied(call.id, call.name, call.args, decision.reason);
      this.emit({ type: "tool.denied", payload: { callId: call.id, tool: call.name, reason: decision.reason } });
      return out(`denied: ${decision.reason}. Choose another approach.`, true);
    }
    // append → fsync → acknowledge: the IN_FLIGHT record is on disk before any side effect.
    this.d.ledger.inFlight(call.id, call.name, call.args, this.d.attribution.taskId);
    this.emit({
      type: "tool.started",
      payload: { callId: call.id, tool: call.name, argsSummary: summarizeArgs(call.args) },
    });
    const started = Date.now();
    let result: ToolResult;
    try {
      result = await invoke(tool, call.args, {
        ...this.d.toolContext,
        ...(signal ? { signal } : {}),
        onOutput: (chunk, stream) => {
          this.emit({ type: "tool.output", payload: { callId: call.id, chunk, stream } });
          this.d.toolContext.onOutput?.(chunk, stream);
        },
      });
    } catch (e) {
      result = { content: e instanceof Error ? e.message : String(e), isError: true };
    }
    const ms = Date.now() - started;
    this.d.ledger.completed(call.id, {
      resultSummary: result.content.slice(0, 500),
      isError: !!result.isError,
      ...(result.details?.unifiedDiff ? { diff: result.details.unifiedDiff } : {}),
      ...(result.details?.path ? { path: String(result.details.path) } : {}),
    });
    if (result.details?.unifiedDiff && result.details.path) {
      this.emit({
        type: "file.changed",
        payload: {
          path: String(result.details.path),
          diff: result.details.unifiedDiff,
          added: result.details.added ?? 0,
          removed: result.details.removed ?? 0,
          callId: call.id,
        },
      });
    }
    this.emit({
      type: "tool.completed",
      payload: {
        callId: call.id,
        tool: call.name,
        ok: !result.isError,
        summary: result.content.split("\n")[0]!.slice(0, 160),
        durationMs: ms,
      },
    });
    await runAfterTool(this.d.hooks ?? {}, info, result, ms);
    this.trace(call, started, ms, result, approvedBy);
    return out(result.content, !!result.isError);
  }

  private trace(
    call: { id: string; name: string; args: unknown },
    ts: number,
    ms: number,
    result: ToolResult,
    decision: string,
  ): void {
    this.d.tracer?.write({
      ts,
      kind: isMemoryTool(call.name) ? "memory" : "tool",
      name: call.name,
      projectId: this.d.attribution.projectId,
      agentId: this.d.attribution.agentId,
      ...(this.d.attribution.taskId ? { taskId: this.d.attribution.taskId } : {}),
      durationMs: ms,
      ok: !result.isError,
      input: call.args,
      output: { content: result.content, ...(result.details ? { details: result.details } : {}) },
      meta: { callId: call.id, decision },
    });
  }
}
