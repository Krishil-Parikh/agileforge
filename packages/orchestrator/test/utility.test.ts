// P11-10: failure classification (rules + utility model) and summaries, never blocking on a missing model.
import { expect, test } from "bun:test";
import type { LLMClient } from "@agileforge/llm";
import { classifyFailure, classifyFailureByRules, summarize } from "../src/index.ts";

test("rules classify the common shapes", () => {
  expect(classifyFailureByRules("ModuleNotFoundError: No module named 'fastapi'").kind).toBe("env_missing");
  expect(classifyFailureByRules("src/a.ts(3,5): error TS2322: Type 'string' is not assignable").kind).toBe(
    "type_error",
  );
  expect(classifyFailureByRules("(fail) orders > create [2ms]\nexpect(received).toBe(201)").kind).toBe("test_failure");
  expect(classifyFailureByRules("Error: test timed out after 5000ms").kind).toBe("timeout");
  expect(classifyFailureByRules("SyntaxError: Unexpected token }").kind).toBe("build_error");
  const c = classifyFailureByRules(
    "E   AttributeError: 'FixtureManager' object has no attribute '_arg2fixturedefs'\n1 error during collection",
  );
  expect(c.kind).toBe("unknown"); // honest: not dressed up as a test failure
});

test("utility model answers when present; falls back to rules when it fails or is absent", async () => {
  const good = {
    structured: async () => ({ value: { kind: "flaky", summary: "race in orders test", retryable: true } }),
  } as unknown as LLMClient;
  const bad = {
    structured: async () => {
      throw new Error("offline");
    },
  } as unknown as LLMClient;
  const at = { projectId: "p" };
  expect((await classifyFailure(good, "(fail) x", at)).kind).toBe("flaky");
  expect((await classifyFailure(bad, "(fail) x", at)).kind).toBe("test_failure");
  expect((await classifyFailure(undefined, "Cannot find module 'zod'", at)).kind).toBe("env_missing");
  expect(await summarize(undefined, "short", { purpose: "t", projectId: "p" })).toBe("short");
  expect((await summarize(bad, "y".repeat(2000), { purpose: "t", projectId: "p", maxChars: 50 })).length).toBe(50);
});
