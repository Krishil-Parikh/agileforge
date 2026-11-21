import { expect, test } from "bun:test";
import { toPiContext } from "../src/providers/pi-bridge.ts";
import { normalizePi } from "../src/stream/normalize.ts";
import { repairJson } from "../src/tools/schema.ts";
import type { StreamEvent } from "../src/types.ts";

const model = { provider: "ollama", model: "qwen3:8b" };
const usage = (u: { input: number; output: number; cacheRead: number }) => ({
  inputTokens: u.input,
  cachedInputTokens: u.cacheRead,
  outputTokens: u.output,
  costUsd: 0,
});

async function* piEvents() {
  const partial = {
    content: [{ type: "toolCall", id: "c1", name: "add", arguments: {} }],
    usage: {},
    stopReason: "pending",
  };
  yield { type: "start", partial };
  yield { type: "thinking_delta", delta: "hmm", contentIndex: 0, partial };
  yield { type: "text_delta", delta: "Hi", contentIndex: 0, partial };
  yield { type: "toolcall_start", contentIndex: 0, partial };
  yield { type: "toolcall_delta", delta: '{"a":2', contentIndex: 0, partial };
  yield {
    type: "toolcall_end",
    contentIndex: 0,
    toolCall: { id: "c1", name: "add", arguments: { a: 2 }, thoughtSignature: "sig" },
    partial,
  };
  yield {
    type: "done",
    reason: "toolUse",
    message: {
      content: [],
      usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 0, totalTokens: 15, cost: { total: 0 } },
      stopReason: "toolUse",
    },
  };
}

test("pi events normalise to one StreamEvent shape", async () => {
  const out: StreamEvent[] = [];
  for await (const e of normalizePi(piEvents(), { model, usage })) out.push(e);
  expect(out.map((e) => e.type)).toEqual([
    "reasoning_delta",
    "text_delta",
    "tool_call_start",
    "tool_call_delta",
    "tool_call_end",
    "usage",
    "done",
  ]);
  expect(out[4]).toMatchObject({ id: "c1", args: { a: 2 }, providerMeta: { thoughtSignature: "sig" } });
  expect(out[6]).toMatchObject({ stopReason: "tool_use" });
});

test("pi error events are classified", async () => {
  async function* errs() {
    yield {
      type: "error",
      reason: "error",
      error: { content: [], usage: undefined, stopReason: "error", errorMessage: "429 Too Many Requests" },
    };
  }
  const out: StreamEvent[] = [];
  for await (const e of normalizePi(errs() as never, { model, usage })) out.push(e);
  expect(out.at(-1)).toMatchObject({ type: "error", error: { kind: "rate_limited", retryable: true } });
});

test("transcript → pi context keeps tool names and system prompt", () => {
  const ctx = toPiContext(
    [
      { role: "system", content: [{ type: "text", text: "be brief" }] },
      { role: "user", content: [{ type: "text", text: "go" }] },
      { role: "assistant", content: [{ type: "tool_call", id: "c1", name: "read", args: { p: 1 } }] },
      { role: "tool", content: [{ type: "tool_result", callId: "c1", content: "file body" }] },
    ],
    model,
    "openai-completions",
  );
  expect(ctx.systemPrompt).toBe("be brief");
  expect(ctx.messages.map((m) => m.role)).toEqual(["user", "assistant", "toolResult"]);
  expect(ctx.messages[2]).toMatchObject({ toolName: "read", toolCallId: "c1" });
});

test("repairJson fixes common model JSON mistakes", () => {
  expect(repairJson('```json\n{"a": 1,}\n```')).toEqual({ a: 1 });
  expect(repairJson('{"a": [1, 2')).toEqual({ a: [1, 2] });
  expect(repairJson('Sure! {"ok": true}')).toEqual({ ok: true });
  expect(repairJson("nope")).toBeUndefined();
});
