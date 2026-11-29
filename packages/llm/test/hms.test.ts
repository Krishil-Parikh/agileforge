// 100milionseek (hms): the request goes to its base URL with the Bearer key and pi-ai's DeepSeek compat
// (max_tokens, no `store`, no developer role), and streamed reasoning_content comes back as reasoning deltas.
import { afterEach, expect, test } from "bun:test";
import { createKeyStore } from "../src/auth/keys.ts";
import { ModelCatalog } from "../src/models/catalog.ts";
import { HmsProvider } from "../src/providers/hms.ts";
import type { StreamEvent } from "../src/types.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const sse = (chunks: unknown[]) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  });
const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: unknown) => ({
  id: "c1",
  object: "chat.completion.chunk",
  model: "deepseek-v4.1-flash-free",
  choices: [{ index: 0, delta, finish_reason: finish }],
  ...(usage ? { usage } : {}),
});

test("streams through the OpenAI-compatible endpoint with DeepSeek compat", async () => {
  let seen: { url: string; auth: string | null; body: Record<string, unknown> } | undefined;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const req = url instanceof Request ? url : new Request(String(url), init);
    seen = {
      url: req.url,
      auth: req.headers.get("authorization"),
      body: (await req.json()) as Record<string, unknown>,
    };
    return sse([
      chunk({ role: "assistant", content: "" }),
      chunk({ reasoning_content: "17*23 = 391" }),
      chunk({ content: "391" }),
      chunk({}, "stop", { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 }),
    ]);
  }) as typeof fetch;

  const p = new HmsProvider({ catalog: new ModelCatalog(), apiKey: () => "hms-test" });
  const events: StreamEvent[] = [];
  for await (const e of p.stream({
    model: { provider: "hms", model: "deepseek-v4.1-flash-free" },
    messages: [
      { role: "system", content: [{ type: "text", text: "be brief" }] },
      { role: "user", content: [{ type: "text", text: "17*23?" }] },
    ],
    maxOutputTokens: 100,
    attribution: { projectId: "p", agentId: "a", purpose: "test" },
  }))
    events.push(e);

  expect(seen?.url).toBe("https://100milionseek.top/v1/chat/completions");
  expect(seen?.auth).toBe("Bearer hms-test");
  expect(seen?.body.model).toBe("deepseek-v4.1-flash-free");
  expect(seen?.body.max_tokens).toBe(100 + 24_576); // answer budget + reasoning headroom
  expect(seen?.body.max_completion_tokens).toBeUndefined();
  expect(seen?.body.store).toBeUndefined();
  expect((seen!.body.messages as Array<{ role: string }>)[0]!.role).toBe("system");
  expect(events.filter((e) => e.type === "reasoning_delta").length).toBeGreaterThan(0);
  expect(
    events
      .filter((e) => e.type === "text_delta")
      .map((e) => (e as { text: string }).text)
      .join(""),
  ).toBe("391");
  expect(events.at(-1)?.type).toBe("done");
});

test("lists chat models only and reads HMS_API_KEY", async () => {
  const f = (async () =>
    Response.json({
      data: [{ id: "deepseek-v4.1-flash-free" }, { id: "jev-1.13-free", endpoint: "/v1/systemone" }],
    })) as unknown as typeof fetch;
  const p = new HmsProvider({ catalog: new ModelCatalog(), apiKey: () => "k", fetch: f });
  expect(await p.listModels()).toEqual(["deepseek-v4.1-flash-free"]);
  expect(await new HmsProvider({ catalog: new ModelCatalog(), apiKey: () => undefined }).available()).toBe(false);
  expect(createKeyStore({ env: { HMS_API_KEY: "hms-x" }, path: "/nonexistent" }).get("hms")).toBe("hms-x");
});

test("100milionseek's busy/saturated answers are retryable overloads, not unknown errors", async () => {
  const { classifyError } = await import("../src/reliability/classify.ts");
  for (const m of [
    "The service is busy right now. Please try again in a moment.",
    "upstream_saturated",
    '524 {"title":"Error 524: A timeout occurred"}',
  ])
    expect(classifyError("hms", new Error(m))).toMatchObject({ kind: "overloaded", retryable: true });
});

test("reasoning headroom keeps the caller's answer budget, capped at the 64K output limit", async () => {
  const { hmsMaxTokens } = await import("../src/providers/hms.ts");
  expect(hmsMaxTokens(4000)).toBe(28_576);
  expect(hmsMaxTokens(undefined)).toBe(8192 + 24_576);
  expect(hmsMaxTokens(60_000)).toBe(65_536);
});
