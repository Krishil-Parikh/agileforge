// max_tokens = min(model max output, context window − estimated input − margin), per model.
import { expect, test } from "bun:test";
import type { Message } from "../src/types.ts";
import { MIN_OUTPUT_TOKENS, outputBudget } from "../src/usage/output-budget.ts";

const msg = (chars: number): Message[] => [{ role: "user", content: [{ type: "text", text: "x".repeat(chars) }] }];

test("a small prompt gets the model's full output limit", () => {
  expect(outputBudget({ contextWindow: 198_000, maxOutputTokens: 65_536 }, msg(400))).toBe(65_536);
  expect(outputBudget({ contextWindow: 1_048_576, maxOutputTokens: 65_536 }, msg(400))).toBe(65_536);
});

test("a large prompt gets what the window has left after input and margin", () => {
  // 16K Ollama window, ~8000-token prompt: 16384 − 8004 − (1024 + 2001) = 5355, below the 8192 output limit.
  expect(outputBudget({ contextWindow: 16_384, maxOutputTokens: 8192 }, msg(32_000))).toBe(5355);
});

test("tool schemas count as input", () => {
  const tools = [{ name: "t", description: "d".repeat(4000), parameters: {} }];
  const without = outputBudget({ contextWindow: 16_384, maxOutputTokens: 8192 }, msg(32_000));
  expect(outputBudget({ contextWindow: 16_384, maxOutputTokens: 8192 }, msg(32_000), tools)).toBeLessThan(without);
});

test("an overflowing prompt still sends a minimum budget (the provider reports the overflow)", () => {
  expect(outputBudget({ contextWindow: 4096, maxOutputTokens: 8192 }, msg(40_000))).toBe(MIN_OUTPUT_TOKENS);
});

test("a model with no output limit recorded falls back to 8192", () => {
  expect(outputBudget({ contextWindow: 198_000, maxOutputTokens: 0 }, msg(400))).toBe(8192);
});
