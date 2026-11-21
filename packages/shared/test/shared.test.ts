import { expect, test } from "bun:test";
import { formatDuration, formatTokens, redact, ulid } from "../src/index.ts";

test("ulids are sortable and unique within a millisecond", () => {
  const ids = Array.from({ length: 200 }, () => ulid(1_700_000_000_000));
  expect(new Set(ids).size).toBe(200);
  expect([...ids].sort()).toEqual(ids);
  expect(ids[0]).toHaveLength(26);
});

test("redact hides keys, tokens and kv secrets", () => {
  const s = redact(`key=AIza${"x".repeat(35)} Authorization: Bearer abcdefghijklmnop api_key="hunter22222"`);
  expect(s).not.toContain("AIza");
  expect(s).not.toContain("abcdefghijklmnop");
  expect(s).not.toContain("hunter22222");
  expect(redact("my secret value", ["secret value"])).toBe("my [REDACTED]");
});

test("formatters follow design units", () => {
  expect(formatDuration(252_000)).toBe("4m 12s");
  expect(formatTokens(12_345)).toBe("12k");
});
