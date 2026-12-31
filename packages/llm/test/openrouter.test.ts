// OpenRouter: keys from .env, and moving to the next key when one is rate limited, out of credits or refused.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDotEnv, splitKeys } from "../src/auth/dotenv.ts";
import { KeyRing } from "../src/auth/key-ring.ts";
import { createKeyStore } from "../src/auth/keys.ts";
import { ModelCatalog } from "../src/models/catalog.ts";
import { putModelFirst } from "../src/openrouter-setup.ts";
import { OpenRouterProvider } from "../src/providers/openrouter.ts";
import { keyVerdict } from "../src/providers/openrouter-limits.ts";
import { toModelInfo } from "../src/providers/openrouter-models.ts";
import { loadLLMConfig } from "../src/routing/profiles.ts";
import type { LLMError, StreamEvent } from "../src/types.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const MODEL = "qwen/qwen3.8-27b";
const refuse = (code: number, message: string, metadata: unknown = {}) =>
  Response.json({ error: { message, code, metadata } }, { status: code });
const answer = (text: string) => {
  const c = (delta: unknown, finish: string | null, usage?: unknown) =>
    `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: MODEL, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
  const usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.0042, is_byok: false };
  return new Response(`${c({ content: text }, null)}${c({}, "stop", usage)}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
};

/** Runs one request; `reply` decides per key. Returns the keys used, in order, and the events. */
function setup(keys: string[], reply: (key: string) => Response, now?: () => number) {
  const used: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const key = new Request(url as string, init).headers.get("authorization")!.replace("Bearer ", "");
    used.push(key);
    return reply(key);
  }) as typeof fetch;
  const p = new OpenRouterProvider({ catalog: new ModelCatalog(), apiKeys: () => keys, ...(now ? { now } : {}) });
  const ask = async (agentId = "a") => {
    const events: StreamEvent[] = [];
    for await (const e of p.stream({
      model: { provider: "openrouter", model: MODEL },
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      attribution: { projectId: "p", agentId, purpose: "test" },
    }))
      events.push(e);
    return events;
  };
  return { used, ask };
}
const errorOf = (events: StreamEvent[]) => (events.at(-1) as { error?: LLMError }).error;

test(".env: several keys on one line, spaces, quotes, comments, any case", () => {
  const env = parseDotEnv('# note\nopenrouter_api_key = k1, "k2" ,k3, k1 # mine\nexport B="x#y"\nEMPTY=\n');
  expect(splitKeys(env.OPENROUTER_API_KEY)).toEqual(["k1", "k2", "k3"]);
  expect(env.B).toBe("x#y");
  expect(env.EMPTY).toBe("");
  const store = createKeyStore({ env: { OPENROUTER_API_KEY: "k1,k2" }, path: "/nonexistent" });
  expect(store.all("openrouter")).toEqual(["k1", "k2"]);
  // Each key on its own must be hidden from logs, not only the joined value.
  expect(store.secrets()).toEqual(expect.arrayContaining(["k1", "k2"]));
});

test("a rate limited key hands the same request to the next one, and rests until its reset time", async () => {
  let now = Date.now();
  const reset = now + 60_000;
  const { used, ask } = setup(
    ["k1", "k2"],
    (k) =>
      k === "k1" && now < reset
        ? refuse(429, "Rate limit exceeded: free-models-per-min", { headers: { "X-RateLimit-Reset": String(reset) } })
        : answer("ok"),
    () => now,
  );
  const events = await ask();
  expect(used).toEqual(["k1", "k2"]);
  expect(events.some((e) => e.type === "error")).toBe(false);
  expect(events.filter((e) => e.type === "usage")).toHaveLength(1);
  // OpenRouter's own figure, not the catalog price.
  expect((events.find((e) => e.type === "usage") as { usage: { costUsd: number } }).usage.costUsd).toBe(0.0042);
  await ask("b");
  expect(used).toEqual(["k1", "k2", "k2"]);
  now = reset + 1000;
  await ask("c");
  expect(used.at(-1)).toBe("k1");
}, 60_000);

test("when every key is limited the router is told how long to wait, without another request", async () => {
  const now = Date.now();
  const { used, ask } = setup(
    ["k1", "k2"],
    (k) =>
      refuse(429, "Rate limit exceeded", {
        headers: { "X-RateLimit-Reset": String(now + (k === "k1" ? 90_000 : 30_000)) },
      }),
    () => now,
  );
  expect(errorOf(await ask())).toMatchObject({ kind: "rate_limited", retryable: true, retryAfter: 31 });
  await ask();
  expect(used).toEqual(["k1", "k2"]);
}, 60_000);

test("no credits and refused keys move on; with none left the fallback model takes over", async () => {
  const { used, ask } = setup(["k1", "k2"], (k) =>
    k === "k1" ? refuse(401, "User not found.") : refuse(402, "Insufficient credits"),
  );
  expect(errorOf(await ask())).toMatchObject({ kind: "unavailable", retryable: false });
  expect(errorOf(await ask())!.message).toContain("no credits left");
  expect(used).toEqual(["k1", "k2"]);
}, 60_000);

test("an error that is not about the key is not repeated on every key", async () => {
  const { used, ask } = setup(["k1", "k2"], () => refuse(400, "messages: invalid"));
  expect(errorOf(await ask())?.kind).toBe("bad_request");
  expect(used).toEqual(["k1"]);
}, 60_000);

test("agents keep their key, new agents get the least recently used one, limits are per model", () => {
  const ring = new KeyRing(() => ["k1", "k2"]);
  expect([ring.pick("m", "a"), ring.pick("m", "b"), ring.pick("m", "a")]).toEqual(["k1", "k2", "k1"]);
  ring.block("k1", "m", 1000, "rate_limited");
  expect(ring.pick("m", "a")).toBe("k2");
  expect(ring.waitMs("m")).toBe(0);
  expect(ring.blockOf("k1", "other")).toBeUndefined();
  ring.block("k1", null, 1000, "rejected");
  expect(ring.blockOf("k1", "other")?.reason).toBe("rejected");
});

test("reading limits from errors", () => {
  expect(keyVerdict("429: Provider returned error, temporarily rate-limited upstream")).toMatchObject({
    reason: "rate_limited",
    forMs: 20_000,
  });
  expect(keyVerdict("403: flagged by moderation")).toBeUndefined();
  expect(keyVerdict("503: overloaded")).toBeUndefined();
});

test("model limits come from OpenRouter's list, with a bounded output size", () => {
  const info = toModelInfo({
    id: "x/y:free",
    top_provider: { context_length: 1000, max_completion_tokens: 900_000 },
    pricing: { prompt: "0.00000006", completion: "0" },
    supported_parameters: ["tools", "reasoning"],
    reasoning: { mandatory: true },
  });
  expect(info).toMatchObject({ contextWindow: 1000, maxOutputTokens: 32_768, tools: true, alwaysReasons: true });
  expect(info.price.input).toBeCloseTo(0.06);
});

test("putting a model first keeps the other settings and backs the file up", () => {
  const home = mkdtempSync(join(tmpdir(), "af-or-"));
  writeFileSync(
    join(home, "llm.yaml"),
    "budgets: { project_usd: 7 }\nprofiles:\n  dev: { primary: { provider: hms, model: d }, fallbacks: [ { provider: openrouter, model: old } ] }\n",
  );
  expect(putModelFirst({ provider: "openrouter", model: MODEL }, home)).toEqual([`openrouter/${MODEL}`, "hms/d"]);
  const cfg = loadLLMConfig({ home });
  expect(cfg.budgets.project_usd).toBe(7);
  expect(cfg.profiles.advisor).toMatchObject({ primary: { provider: "openrouter" }, reasoning: "high" });
  expect(readFileSync(join(home, "llm.yaml"), "utf8")).not.toContain("old");
});
