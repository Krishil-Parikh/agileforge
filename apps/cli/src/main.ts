#!/usr/bin/env bun
// agileforge — CLI entry. With no arguments it starts the daemon if needed and opens the web app; `tui` opens the
// terminal app (design §6.1). Every app action is also available as a CLI command (design §12).
import { discover, readService, stop } from "@agileforge/events";
import "./commands/project.ts";
import "./commands/durability.ts";
import "./commands/memory.ts";
import "./commands/logs.ts";
import { registerCatalog } from "./commands/catalog.ts";
import { doctor } from "./commands/doctor.ts";
import { needsSetup, runSetup } from "./commands/setup.ts";
import { runWeb } from "./commands/web.ts";
import { connect, daemonCommand } from "./connect.ts";
import { COMMANDS, type CommandContext } from "./registry.ts";

// After the hand-written commands: the shared §5.2 catalog fills in every other command (P12-05).
registerCatalog();

import { dim, green, red } from "./table.ts";

const HELP = `virtualpod — an autonomous Agile software team on your machine

start here:
  virtualpod                       open the web app
  virtualpod web [--port <n>] [--no-open]
  virtualpod tui                   open the terminal app
  virtualpod setup                 connect a model: Gemini key and/or local Ollama (re-run any time)
  virtualpod setup --openrouter [--model <id>]   use OpenRouter with the keys in .env (OPENROUTER_API_KEY=key_1,key_2)
  virtualpod setup --ollama-model qwen2.5-coder:7b   use one local Ollama model for everything
  virtualpod doctor                check this machine
  virtualpod logs [--full]         every LLM, tool and memory call, with full input and output

more:
  virtualpod daemon start|stop|status|restart
${Object.values(COMMANDS)
  .map((c) => `  virtualpod ${c.usage.padEnd(30)} ${c.summary}`)
  .join("\n")}
  virtualpod help
`;

async function daemonCmd(sub: string | undefined): Promise<number> {
  switch (sub) {
    case "status": {
      const ep = await discover();
      const info = readService();
      if (ep && info)
        console.log(
          `${green("● running")} pid ${info.pid} · ${info.url} · since ${new Date(info.startedAt).toLocaleString()}`,
        );
      else console.log(`${red("○ stopped")}${info ? dim(" (stale service.json)") : ""}`);
      return ep ? 0 : 1;
    }
    case "start": {
      await connect();
      return daemonCmd("status");
    }
    case "stop": {
      const ok = await stop();
      console.log(ok ? "stopped" : "not running");
      return 0;
    }
    case "restart":
      await stop();
      return daemonCmd("start");
    case "run": {
      // Foreground mode (for debugging): exec the daemon in this terminal.
      const p = Bun.spawn(daemonCommand(), { stdio: ["inherit", "inherit", "inherit"] });
      return await p.exited;
    }
    default:
      console.error("usage: virtualpod daemon start|stop|status|restart|run");
      return 2;
  }
}

const DISPLAY_FLAGS = /^--(theme|ascii|reduced-motion|no-color)(=|$)/;

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "web")
    return runWeb(await connect(), rest, async () => {
      await stop();
      return (await connect({ quiet: true })).endpoint;
    });
  // Display flags (--theme light --ascii --reduced-motion --no-color) belong to the terminal app.
  if (cmd === "tui" || DISPLAY_FLAGS.test(cmd)) {
    // First run: no Gemini key and no Ollama yet → guided setup before the app opens.
    if (process.stdin.isTTY && (await needsSetup(await connect({ quiet: true })))) {
      console.log("Welcome to virtualpod. One quick step first: connect a model.\n");
      if ((await runSetup(() => connect({ quiet: true }), [])) !== 0) return 1;
    }
    const { runTui } = await import("@agileforge/tui");
    await runTui({ connect: () => connect({ quiet: true }), argv: cmd === "tui" ? rest : argv });
    return 0;
  }
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return 0;
  }
  if (cmd === "daemon") return daemonCmd(rest[0]);
  if (cmd === "setup") return runSetup(() => connect(), rest);
  if (cmd === "doctor") return doctor(await connect(), rest);
  const entry = COMMANDS[cmd];
  if (!entry) {
    console.error(`unknown command: ${cmd}\n\n${HELP}`);
    return 2;
  }
  const ctx: CommandContext = { client: await connect(), args: rest, out: (s) => console.log(s) };
  return entry.run(ctx);
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(red(String(e instanceof Error ? e.message : e)));
      process.exit(1);
    });
}
