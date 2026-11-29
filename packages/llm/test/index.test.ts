import { expect, test } from "bun:test";
import { z } from "zod";
import {
  createKeyStore,
  createLLM,
  FakeProvider,
  fake,
  handleProxyRequest,
  loadLLMConfig,
  ModelCatalog,
  ProviderRegistry,
  textOf,
} from "../src/index.ts";

const attribution = { projectId: "p", agentId: "a", purpose: "test" };
const noKeys = createKeyStore({ env: {}, path: "/nonexistent/keys.json" });

function cfg(overrides: Record<string, unknown> = {}) {
  const base = loadLLMConfig({ home: "/nonexistent" });
  return {
    ...base,
    profiles: {
      ...base.profiles,
      dev: {
        primary: { provider: "fake", model: "fake-model" },
        fallbacks: [{ provider: "backup", model: "fake-model" }],
      },
    },
    ...overrides,
  } as typeof base;
}

function llmWith(primary: FakeProvider, backup = new FakeProvider({}, "backup")) {
  const registry = new ProviderRegistry().register(primary).register(backup);
  return {
    llm: createLLM({
      registry,
      config: cfg(),
      keys: noKeys,
      catalog: new ModelCatalog(),
      sleep: async () => {},
    }),
    backup,
  };
}

test("complete() accumulates text and tool calls", async () => {
  const p = new FakeProvider({ turns: [fake.toolCall("read", { path: "a.ts" }), fake.text("done")] });
  const { llm } = llmWith(p);
  const r1 = await llm.complete({ profile: "dev", messages: [], attribution });
  expect(r1.message.content[0]).toMatchObject({ type: "tool_call", name: "read", args: { path: "a.ts" } });
  const r2 = await llm.complete({ profile: "dev", messages: [], attribution });
  expect(textOf(r2.message)).toBe("done");
});

test("router retries retryable errors, then falls back and records the fallback", async () => {
  const p = new FakeProvider({
    turns: [fake.error("overloaded"), fake.error("overloaded"), fake.error("overloaded"), fake.error("overloaded")],
  });
  const backup = new FakeProvider({ turns: [fake.text("from backup")] }, "backup");
  const fallbacks: string[] = [];
  const registry = new ProviderRegistry().register(p).register(backup);
  const llm = createLLM({
    registry,
    config: cfg(),
    keys: noKeys,
    catalog: new ModelCatalog(),
    sleep: async () => {},
    sink: { fallback: (e) => fallbacks.push(`${e.from.provider}->${e.to.provider}`) },
  });
  const r = await llm.complete({ profile: "dev", messages: [], attribution });
  expect(textOf(r.message)).toBe("from backup");
  expect(p.requests.length).toBe(4); // 1 + 3 retries
  expect(fallbacks).toEqual(["fake->backup"]);
});

test("a failure after only reasoning is retried; after text it is not", async () => {
  const reset = fake.error("network", "ECONNRESET")[0]!;
  const p = new FakeProvider({
    turns: [[{ type: "reasoning_delta", text: "thinking…" }, reset], fake.text("answer")],
  });
  const { llm } = llmWith(p);
  const r = await llm.complete({ profile: "dev", messages: [], attribution });
  expect(textOf(r.message)).toBe("answer");
  expect(p.requests.length).toBe(2);

  const q = new FakeProvider({ turns: [[{ type: "text_delta", text: "half" }, reset], fake.text("never")] });
  const { llm: llm2 } = llmWith(q);
  await expect(llm2.complete({ profile: "dev", messages: [], attribution })).rejects.toThrow(/ECONNRESET/);
  expect(q.requests.length).toBe(1);
});

test("auth errors trip the circuit immediately (no retries)", async () => {
  const p = new FakeProvider({ turns: [fake.error("auth")] });
  const { llm, backup } = llmWith(p, new FakeProvider({ turns: [fake.text("ok")] }, "backup"));
  await llm.complete({ profile: "dev", messages: [], attribution });
  expect(p.requests.length).toBe(1);
  await llm.complete({ profile: "dev", messages: [], attribution });
  expect(p.requests.length).toBe(1); // circuit open: skipped
  expect(backup.requests.length).toBe(2);
});

test("budget guard stops requests with budget_exceeded", async () => {
  const p = new FakeProvider();
  const registry = new ProviderRegistry().register(p);
  const llm = createLLM({
    registry,
    config: cfg(),
    keys: noKeys,
    catalog: new ModelCatalog(),
    budget: { check: () => ({ ok: false, scope: "project", spentUsd: 41, budgetUsd: 40 }) },
  });
  await expect(llm.complete({ profile: "dev", messages: [], attribution })).rejects.toThrow(/budget_exceeded/);
  expect(p.requests.length).toBe(0);
});

test("unavailable providers are skipped; nothing available → unavailable error", async () => {
  const p = new FakeProvider({ available: false });
  const backup = new FakeProvider({ available: false }, "backup");
  const { llm } = llmWith(p, backup);
  await expect(llm.complete({ profile: "dev", messages: [], attribution })).rejects.toThrow(/unavailable/);
});

test("structured() validates and repairs once", async () => {
  const p = new FakeProvider({
    turns: [fake.text('{"score": "high"}'), fake.text('```json\n{"score": 7,}\n```')],
  });
  const { llm } = llmWith(p);
  const r = await llm.structured({ profile: "dev", messages: [], attribution }, z.object({ score: z.number() }));
  expect(r.value.score).toBe(7);
  expect(p.requests.length).toBe(2);
  const sys = p.requests[0]!.messages[0]!;
  expect(sys.role).toBe("system");
});

test("usage cost is attributed through the sink", async () => {
  const p = new FakeProvider({ turns: [fake.text("hello")] });
  const seen: number[] = [];
  const registry = new ProviderRegistry().register(p);
  const llm = createLLM({
    registry,
    config: cfg(),
    keys: noKeys,
    catalog: new ModelCatalog(),
    sink: { usage: (e) => seen.push(e.usage.outputTokens) },
  });
  await llm.complete({ profile: "dev", messages: [], attribution });
  expect(seen.length).toBe(1);
});

test("embedding chain: nothing installed → no_embeddings result, never throws", async () => {
  const p = new FakeProvider({ available: false });
  const registry = new ProviderRegistry().register(p);
  const llm = createLLM({
    registry,
    keys: noKeys,
    catalog: new ModelCatalog(),
    config: cfg({
      embed: {
        primary: { provider: "ollama", model: "auto" },
        fallbacks: [{ provider: "google", model: "gemini-embedding-001" }],
        on_none: "degrade",
      },
    }),
  });
  const r = await llm.embed(["hello"]);
  expect(r.vectors).toBeNull();
  expect(r.tier).toBe("none");
  expect((await llm.embedder()).tier).toBe("none");
});

test("embedding chain uses the first available tier and records model + dim", async () => {
  const p = new FakeProvider({ embedDim: 16 });
  const registry = new ProviderRegistry().register(p);
  const llm = createLLM({
    registry,
    keys: noKeys,
    catalog: new ModelCatalog(),
    config: cfg({
      embed: { primary: { provider: "fake", model: "fake-embed" }, fallbacks: [], on_none: "degrade" },
    }),
  });
  const r = await llm.embed(["orders api", "orders endpoint"]);
  expect(r.vectors?.length).toBe(2);
  expect(r.dim).toBe(16);
  expect(r.model).toBe("fake/fake-embed");
});

test("proxy mode round-trips through the daemon handler without keys in the worker", async () => {
  const direct = llmWith(new FakeProvider({ turns: [fake.toolCall("grep", { q: "x" }), fake.text("hi")] })).llm;
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => (await handleProxyRequest(direct, req)) ?? new Response("nf", { status: 404 }),
  });
  try {
    const proxy = createLLM({ mode: "proxy", endpoint: `http://127.0.0.1:${server.port}`, token: "t" });
    const r1 = await proxy.complete({
      profile: "dev",
      messages: [{ role: "user", content: [{ type: "text", text: "go" }] }],
      tools: [{ name: "grep", description: "search", args: z.object({ q: z.string() }) }],
      attribution,
    });
    expect(r1.message.content[0]).toMatchObject({ type: "tool_call", name: "grep" });
    const r2 = await proxy.complete({ profile: "dev", messages: [], attribution });
    expect(textOf(r2.message)).toBe("hi");
  } finally {
    server.stop(true);
  }
});

test("Gemini 3+ with no reasoning asks for the low thinking level, never a zero budget or minimal (live-run fixes)", async () => {
  const { thinkingOffAsLowest } = await import("../src/providers/pi-provider.ts");
  expect(thinkingOffAsLowest("google-generative-ai", "gemini-3.5-flash-lite", true)).toEqual({ reasoning: "low" });
  expect(thinkingOffAsLowest("google-generative-ai", "gemini-3.6-flash", true)).toEqual({ reasoning: "low" });
  expect(thinkingOffAsLowest("google-generative-ai", "gemini-3.8-flash", true)).toEqual({ reasoning: "low" });
  expect(thinkingOffAsLowest("google-generative-ai", "gemini-2.5-flash", true)).toEqual({});
  expect(thinkingOffAsLowest("google-generative-ai", "gemini-3.6-flash", false)).toEqual({});
  expect(thinkingOffAsLowest("openai-completions", "gemini-3.6-flash", true)).toEqual({});
});

test("Google 429s: a per-minute retryDelay is waited out on the same model, a daily one fails over (live run)", async () => {
  const { classifyError, retryAfterSeconds } = await import("../src/reliability/classify.ts");
  const { backoffMs, shouldRetry } = await import("../src/reliability/retry.ts");
  const perMinute =
    '{"error":{"code":429,"message":"You exceeded your current quota. Please retry in 33.517s.","details":[{"retryDelay": "33s"}]}}';
  expect(retryAfterSeconds(perMinute)).toBe(33);
  expect(retryAfterSeconds("Please retry in 13h56m2s")).toBe(13 * 3600 + 56 * 60 + 2);
  expect(retryAfterSeconds("Retry-After: 7")).toBe(7);
  expect(retryAfterSeconds("no hint")).toBeUndefined();
  const e = classifyError("google", new Error(perMinute));
  expect(e.kind).toBe("rate_limited");
  expect(backoffMs(0, e)).toBe(33_250);
  expect(shouldRetry(e, 0)).toBe(true);
  const daily = classifyError("google", new Error("429 quota exceeded. Please retry in 13h56m2s."));
  expect(shouldRetry(daily, 0)).toBe(false);
});

test("a daily-quota 429 parks the model for the stated wait: later calls skip straight to the fallback", async () => {
  const daily = [
    {
      type: "error" as const,
      error: {
        kind: "rate_limited" as const,
        message: "429 per day",
        retryable: true,
        provider: "fake",
        retryAfter: 31_779,
      },
    },
  ];
  const p = new FakeProvider({ turns: [daily, fake.text("primary back")] });
  const { llm, backup } = llmWith(p, new FakeProvider({ turns: [fake.text("b1"), fake.text("b2")] }, "backup"));
  expect(textOf((await llm.complete({ profile: "dev", messages: [], attribution })).message)).toBe("b1");
  expect(textOf((await llm.complete({ profile: "dev", messages: [], attribution })).message)).toBe("b2");
  expect(p.requests.length).toBe(1); // no retries, and the second call never knocked on the parked model
  expect(backup.requests.length).toBe(2);
});

test("call trace: the exact request and the complete answer, once per call, also on error", async () => {
  const traces: import("../src/index.ts").LLMCallTrace[] = [];
  const p = new FakeProvider({
    turns: [fake.toolCall("read", { path: "a.ts" }), fake.text("done"), fake.error("auth")],
  });
  const registry = new ProviderRegistry().register(p).register(new FakeProvider({}, "backup"));
  const llm = createLLM({
    registry,
    config: cfg(),
    keys: noKeys,
    catalog: new ModelCatalog(),
    sleep: async () => {},
    trace: (t) => traces.push(t),
  });
  const messages = [{ role: "user" as const, content: [{ type: "text" as const, text: "the full prompt" }] }];
  await llm.complete({ profile: "dev", messages, attribution });
  await llm.complete({ profile: "dev", messages, maxOutputTokens: 99, attribution });
  expect(traces.length).toBe(2);
  expect(traces[0]!.request.messages).toEqual(messages);
  expect(traces[0]!.request.profile).toBe("dev");
  expect(traces[0]!.response.toolCalls).toEqual([{ id: expect.any(String), name: "read", args: { path: "a.ts" } }]);
  expect(traces[1]!.response.text).toBe("done");
  expect(traces[1]!.request.maxOutputTokens).toBe(99);
  expect(traces[0]!.attribution).toEqual(attribution);
});
