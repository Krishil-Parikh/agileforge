// /gw/*: the command palette (the same table the CLI is generated from) and a folder browser for the project wizard.
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { agileforgeHomeDir, COMMAND_SPECS, type DaemonClient, matchCommand, tokenizeCommand } from "@agileforge/events";
import { problem } from "./http.ts";

export async function toolsRoute(client: DaemonClient, req: Request, path: string, url: URL): Promise<Response> {
  if (path === "health") return Response.json({ app: "agileforge", home: agileforgeHomeDir() });
  if (path === "commands" && req.method === "GET")
    return Response.json(COMMAND_SPECS.map(({ run, ...s }) => ({ ...s, runs: !!run })));
  if (path === "commands" && req.method === "POST") {
    const { line, projectId } = (await req.json().catch(() => ({}))) as { line?: string; projectId?: string };
    const match = matchCommand(tokenizeCommand(String(line ?? "").replace(/^\//, "")));
    if (!match) return problem(404, `Unknown command: ${line}`);
    if (match.spec.project && !projectId) return problem(400, "Open a project first.");
    try {
      const out = await match.spec.run?.(client, projectId ?? null, match.args);
      return Response.json({
        screen: match.spec.screen ?? null,
        message: out?.message ?? null,
        data: out?.data ?? null,
      });
    } catch (e) {
      return problem(400, e instanceof Error ? e.message : String(e));
    }
  }
  if (path === "folders" && req.method === "GET") return folders(url.searchParams.get("path") || homedir());
  return problem(404, "Not found");
}

function folders(at: string): Response {
  const path = resolve(at);
  try {
    const entries = readdirSync(path, { withFileTypes: true })
      .filter((e) => !e.name.startsWith(".") && !e.name.startsWith("$"))
      .map((e) => ({ name: e.name, path: join(path, e.name), folder: e.isDirectory() }))
      .sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
    const git = (() => {
      try {
        return !!statSync(join(path, ".git"));
      } catch {
        return false;
      }
    })();
    return Response.json({
      path,
      parent: dirname(path) === path ? null : dirname(path),
      git,
      entries: entries.slice(0, 500),
    });
  } catch {
    return problem(404, `Cannot open ${path}`);
  }
}
