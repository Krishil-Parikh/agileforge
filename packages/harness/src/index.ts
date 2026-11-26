export { type CompactionConfig, compact, DEFAULT_COMPACTION, needsCompaction, splitPoint } from "./compaction.ts";
export { allowList, type HookDecision, type Hooks, runAfterTool, runBeforeTool, type ToolCallInfo } from "./hooks.ts";
export { Ledger, type LedgerMirror, type LedgerRecord, type LedgerState } from "./ledger.ts";
export { AgentLoop, type EventSink, type LoopDeps, type LoopResult, type StopReason } from "./loop.ts";
export {
  instructions,
  type Middleware,
  MiddlewareChain,
  patchToolCalls,
  type TurnRequest,
  volatileContext,
} from "./middleware.ts";
export { MessageQueue, type QueueMode, userText } from "./queue.ts";
export {
  appendDurable,
  type CompactionEntry,
  type MarkerEntry,
  type MessageEntry,
  type ModeEntry,
  Session,
  type SessionEntry,
} from "./session.ts";
export * from "./types.ts";
export const PACKAGE_NAME = "@agileforge/harness";
export { type LoopDetection, LoopGuard, type LoopGuardOptions } from "./loop-guard.ts";
export {
  type InjectionScan,
  isUntrustedTool,
  sanitize,
  scanInjection,
  tagUntrusted,
  UNTRUSTED_RULE,
  UNTRUSTED_TOOLS,
} from "./middleware/sanitize.ts";
export { runSubagent, SUBAGENT_MAX_TURNS, type SubagentResult } from "./subagent.ts";
