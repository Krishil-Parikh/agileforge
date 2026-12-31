// POST /setup/openrouter: tries every key, reports them by position only, and puts the model first.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpRouter } from "../src/http.ts";
import { setupRoutes } from "../src/setup-api.ts";

test("keys from .env are tried one by one and never returned", async () => {
  const home = mkdtempSync(join(tmpdir(), "af-or-home-"));
  writeFileSync(join(home, ".env"), "OPENROUTER_API_KEY = secret-one, secret-two\n");
  const prev = { h: process.env.AGILEFORGE_HOME, f: globalThis.fetch };
  process.env.AGILEFORGE_HOME = home;
  let refuseAll = false;
  globalThis.fetch = (async (_u: string | URL | Request, init?: RequestInit) => {
    const key = new Headers(init?.headers).get("authorization");
    if (refuseAll) return Response.json({ error: { message: "User not found.", code: 401 } }, { status: 401 });
    return key === "Bearer secret-one"
      ? Response.json({ choices: [{ message: { content: "ok" } }] })
      : Response.json({ error: { message: "Insufficient credits.", code: 402 } }, { status: 402 });
  }) as typeof fetch;
  const post = async (r: HttpRouter) =>
    r.handle(new Request("http://x/setup/openrouter", { method: "POST", body: "{}" })).catch((e: Error) => e);
  try {
    const r = new HttpRouter();
    setupRoutes(r);
    const text = await ((await post(r)) as Response).text();
    expect(text).not.toContain("secret-");
    const { data } = JSON.parse(text) as { data: { chain: string[]; keys: unknown[] } };
    expect(data.keys).toEqual([
      { key: 1, state: "works" },
      { key: 2, state: "no_credits", detail: "Insufficient credits." },
    ]);
    expect(data.chain[0]).toBe("openrouter/qwen/qwen3.8-27b");
    const before = readFileSync(join(home, "llm.yaml"), "utf8");
    refuseAll = true;
    const bad = await post(r);
    expect(bad instanceof Error ? bad.message : await (bad as Response).text()).toContain("refused every key");
    expect(readFileSync(join(home, "llm.yaml"), "utf8")).toBe(before);
  } finally {
    globalThis.fetch = prev.f;
    if (prev.h === undefined) delete process.env.AGILEFORGE_HOME;
    else process.env.AGILEFORGE_HOME = prev.h;
  }
});
