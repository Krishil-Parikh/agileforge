// `virtualpod setup` — one guided step to make the team runnable: checks the machine, takes a Gemini key (hidden
// input, validated with Google before it is saved) and/or uses a local Ollama, writes the model chain, and restarts
// the background service so it is used. Re-run any time. Non-interactive: `virtualpod setup --gemini-key <key>`
// (or GEMINI_API_KEY in the environment), `virtualpod setup --ollama-only`.
import type { DaemonClient } from "@agileforge/events";
import { stop } from "@agileforge/events";
import { bold, dim, green, red, yellow } from "../table.ts";
import { setupOpenRouter } from "./setup-openrouter.ts";

export interface SetupStatus {
  gemini: { present: boolean; source: "env" | "file" | null };
  openrouter?: { keys: number; model: string };
  ollama: string[] | null;
  ollamaNoTools?: string[];
  chain: string[];
  home: string;
}

/** Read a line without echoing it (falls back to a normal prompt when stdin is not a terminal). */
export async function readSecret(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    for await (const line of console) return String(line).trim();
    return "";
  }
  return new Promise((resolve) => {
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    const done = (v: string) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      resolve(v);
    };
    const onData = (buf: Buffer) => {
      for (const ch of buf.toString("utf8")) {
        if (ch === "\r" || ch === "\n") return done(value.trim());
        if (ch === "\u0003") {
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length) {
            value = value.slice(0, -1);
            process.stdout.write("\b \b");
          }
        } else if (ch >= " ") {
          value += ch;
          process.stdout.write("•");
        }
      }
    };
    stdin.on("data", onData);
  });
}

const flag = (args: string[], name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

/** True when no model provider is usable yet (no Gemini key and no Ollama): bare `virtualpod` runs setup first. */
export async function needsSetup(client: DaemonClient): Promise<boolean> {
  const s = await client.get<SetupStatus>("/setup/status").catch(() => null);
  return !!s && !s.gemini.present && !s.openrouter?.keys && s.ollama === null;
}

export async function runSetup(
  connect: () => Promise<DaemonClient>,
  args: string[],
  out: (s: string) => void = (s) => console.log(s),
): Promise<number> {
  if (args.includes("--openrouter")) return setupOpenRouter(connect, flag(args, "model"), out);
  let client = await connect();
  out(bold("virtualpod setup"));
  const s = await client.get<SetupStatus>("/setup/status");
  out(
    `  ${s.gemini.present ? green("✓") : red("✗")} Gemini key ${s.gemini.present ? dim(`(${s.gemini.source === "env" ? "from the environment" : "saved"})`) : dim("not set")}`,
  );
  out(
    `  ${s.ollama ? green("✓") : yellow("○")} Ollama ${s.ollama ? dim(`running · ${s.ollama.length ? s.ollama.join(", ") : "no models pulled yet (ollama pull qwen2.5-coder:7b)"}`) : dim("not running — optional: local models with no daily quota (https://ollama.com)")}`,
  );
  if (s.ollamaNoTools?.length)
    out(`    ${yellow("!")} ${dim(`cannot call tools, so agents cannot use: ${s.ollamaNoTools.join(", ")}`)}`);
  if (s.chain.length) out(`  ${dim(`current model chain: ${s.chain.join(" → ")}`)}`);
  out("");

  let key = flag(args, "gemini-key") ?? (args.includes("--gemini-key") ? undefined : process.env.GEMINI_API_KEY);
  const ollamaModel = flag(args, "ollama-model");
  const ollamaOnly = args.includes("--ollama-only") || !!ollamaModel;
  if (!key && !ollamaOnly && process.stdin.isTTY) {
    out(`A free Gemini key: ${bold("https://aistudio.google.com/apikey")} (sign in → Create API key → copy).`);
    key = await readSecret(
      s.gemini.present
        ? "Paste a new Gemini key, or press Enter to keep the saved one: "
        : "Paste your Gemini key (hidden), or press Enter to skip: ",
    );
  }

  let chain: string[] = [];
  try {
    if (ollamaOnly || (!key && !s.gemini.present)) {
      if (!s.ollama) {
        out(
          red("Nothing to run models with yet: add a Gemini key or start Ollama, then run `virtualpod setup` again."),
        );
        return 1;
      }
      const r = await client.post<{ chain: string[]; contextModel?: string }>(
        "/setup/ollama",
        ollamaModel ? { model: ollamaModel } : {},
      );
      chain = r.chain;
      if (r.contextModel)
        out(
          `${green("✓")} created ${bold(r.contextModel)} ${dim("(same weights, 16k context: Ollama's default 4096 would cut every agent prompt)")}`,
        );
    } else {
      out(dim("checking the key with Google…"));
      const r = await client.post<{ chain: string[]; models: number }>("/setup/gemini", key ? { key } : {});
      chain = r.chain;
      out(`${green("✓")} key works · ${r.models} models available to it`);
    }
  } catch (e) {
    out(red(`✗ ${e instanceof Error ? e.message : String(e)}`));
    return 1;
  }
  out(`${green("✓")} model chain: ${chain.join(" → ")}`);
  out(dim(`  saved in ${s.home} (keys.json, llm.yaml, models.json); each Gemini model has its own free daily quota`));

  out(dim("restarting the background service so it uses the new settings…"));
  await stop();
  client = await connect();
  const after = await client.get<SetupStatus>("/setup/status");
  out(`${green("✓")} ready · ${after.chain[0] ?? "?"} first`);
  out("");
  out(`All set. Type ${bold("virtualpod")} to open the app, or ${bold("virtualpod doctor")} for a full health check.`);
  return 0;
}
