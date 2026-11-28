// `virtualpod setup` routes: status shape, and a bad key is reported without writing anything.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpRouter } from "../src/http.ts";
import { setupRoutes } from "../src/setup-api.ts";

test("setup status, and a rejected key leaves no files behind", async () => {
  const home = mkdtempSync(join(tmpdir(), "af-setup-home-"));
  const prev = { h: process.env.AGILEFORGE_HOME, g: process.env.GEMINI_API_KEY, f: globalThis.fetch };
  process.env.AGILEFORGE_HOME = home;
  delete process.env.GEMINI_API_KEY;
  globalThis.fetch = (async (u: string | URL | Request) =>
    String(u).includes("googleapis")
      ? new Response(JSON.stringify({ error: { message: "API key not valid." } }), { status: 400 })
      : new Response("", { status: 500 })) as typeof fetch;
  try {
    const r = new HttpRouter();
    setupRoutes(r);
    const st = (await (await r.handle(new Request("http://x/setup/status")))!.json()) as {
      data: { gemini: { present: boolean }; ollama: unknown; home: string };
    };
    expect(st.data.gemini.present).toBe(false);
    expect(st.data.ollama).toBeNull();
    expect(st.data.home).toBe(home);
    const bad = await r
      .handle(new Request("http://x/setup/gemini", { method: "POST", body: JSON.stringify({ key: "nope" }) }))
      .catch((e: Error) => e);
    expect(String(bad instanceof Error ? bad.message : await (bad as Response).text())).toContain("API key not valid.");
    expect(existsSync(join(home, "keys.json"))).toBe(false);
    expect(existsSync(join(home, "llm.yaml"))).toBe(false);
  } finally {
    globalThis.fetch = prev.f;
    if (prev.h === undefined) delete process.env.AGILEFORGE_HOME;
    else process.env.AGILEFORGE_HOME = prev.h;
    if (prev.g !== undefined) process.env.GEMINI_API_KEY = prev.g;
  }
});
