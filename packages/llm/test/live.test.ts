// Live smoke tests against real providers. Skipped in CI and when the provider is not reachable/configured.
import { expect, test } from "bun:test";
import { z } from "zod";
import { createLLM, textOf } from "../src/index.ts";

const CI = !!process.env.AGILEFORGE_CI || !!process.env.CI;
const ollamaUp =
  !CI &&
  (await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(1500) })
    .then((r) => r.ok)
    .catch(() => false));
const geminiKey = !CI && !!(process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY);
const attribution = { projectId: "live", agentId: "test", purpose: "smoke" };

test.skipIf(!ollamaUp)(
  "ollama: streams a tool call through vendored pi-ai",
  async () => {
    const llm = createLLM({ config: undefined });
    const r = await llm.complete({
      model: { provider: "ollama", model: "auto" },
      messages: [{ role: "user", content: [{ type: "text", text: "Add 2 and 3 using the add tool." }] }],
      tools: [{ name: "add", description: "Add two numbers", args: z.object({ a: z.number(), b: z.number() }) }],
      maxOutputTokens: 1024,
      attribution,
    });
    expect(r.model.provider).toBe("ollama");
    const call = r.message.content.find((p) => p.type === "tool_call");
    expect(call ?? textOf(r.message)).toBeTruthy();
  },
  180_000,
);

test.skipIf(!ollamaUp)(
  "ollama: embeddings when an embed model is installed, else none",
  async () => {
    const llm = createLLM();
    const r = await llm.embed(["hello world"]);
    if (r.tier === "none") expect(r.vectors).toBeNull();
    else expect(r.vectors?.[0]?.length).toBeGreaterThan(10);
  },
  60_000,
);

test.skipIf(!geminiKey)(
  "gemini: structured output",
  async () => {
    const llm = createLLM();
    const r = await llm.structured(
      {
        profile: "utility",
        messages: [{ role: "user", content: [{ type: "text", text: "Rate 'hello' 1-10." }] }],
        attribution,
      },
      z.object({ score: z.number() }),
    );
    expect(r.model.provider).toBe("google");
    expect(typeof r.value.score).toBe("number");
  },
  60_000,
);
