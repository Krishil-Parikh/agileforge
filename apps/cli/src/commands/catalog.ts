// Every DESIGN §5.2 command on the CLI too (plan P12-05; DESIGN §12), generated from the shared catalog in
// @agileforge/events — the TUI palette uses the same table. Hand-written commands (pause, checkpoint, restart,
// memory, graph, task, new, …) keep their richer output; the catalog fills in every other first word.
// Project selection: --project/-p <id|name>, else $AGILEFORGE_PROJECT, else the only project.
import { COMMAND_SPECS, type CommandSpec, type DaemonClient, type ProjectSummary } from "@agileforge/events";
import { COMMANDS, register } from "../registry.ts";
import { dim, green } from "../table.ts";

function takeProjectFlag(args: string[]): { project: string | undefined; rest: string[] } {
  const rest = [...args];
  for (const f of ["--project", "-p"]) {
    const i = rest.indexOf(f);
    if (i >= 0) {
      const v = rest[i + 1];
      rest.splice(i, 2);
      return { project: v, rest };
    }
  }
  return { project: undefined, rest };
}

export async function resolveProject(client: DaemonClient, q: string | undefined): Promise<string> {
  const ps = await client.get<ProjectSummary[]>("/projects");
  const want = q ?? process.env.AGILEFORGE_PROJECT;
  if (want) {
    const hit = ps.find((p) => p.id === want || p.name === want);
    if (!hit) throw new Error(`no project "${want}"`);
    return hit.id;
  }
  if (ps.length === 1) return ps[0]!.id;
  throw new Error(
    ps.length ? "several projects — pass --project <id|name> (or set AGILEFORGE_PROJECT)" : "no projects yet",
  );
}

const words = (s: CommandSpec) => s.name.split(" ");

export function registerCatalog(): void {
  const byFirst = new Map<string, CommandSpec[]>();
  for (const s of COMMAND_SPECS) {
    const w = words(s)[0]!;
    if (COMMANDS[w] || w === "help") continue; // hand-written command, or main()'s own help
    byFirst.set(w, [...(byFirst.get(w) ?? []), s]);
  }
  for (const [first, specs] of byFirst) {
    const multi = specs.some((s) => words(s).length > 1);
    register(first, {
      usage: specs.map((s) => `${s.name}${s.args ? ` ${s.args}` : ""}`).join(" | "),
      summary:
        specs.length === 1
          ? specs[0]!.summary
          : `${first}: ${specs.map((s) => words(s).slice(1).join(" ") || "(default)").join(", ")}`,
      async run({ client, args, out }) {
        const { project, rest } = takeProjectFlag(args);
        const spec = multi
          ? (specs.find((s) => words(s)[1] === rest[0]) ?? specs.find((s) => words(s).length === 1))
          : specs[0];
        if (!spec) {
          out(
            `usage: virtualpod ${specs.map((s) => `${s.name}${s.args ? ` ${s.args}` : ""}`).join("\n       virtualpod ")}`,
          );
          return 2;
        }
        const posArgs = multi && words(spec).length > 1 ? rest.slice(1) : rest;
        if (spec.name === "open") {
          out(
            `project ${await resolveProject(client, posArgs[0] ?? project)} — run \`agileforge\` to open the TUI on it`,
          );
          return 0;
        }
        if (!spec.run) {
          out(dim(`${spec.summary}: open it in the TUI (screen ${spec.screen ?? "—"})`));
          return 0;
        }
        const id = spec.project ? await resolveProject(client, project) : null;
        const r = await spec.run(client, id, posArgs);
        if (r.message) out(green(r.message));
        // A document reads as markdown, not as one JSON string full of escaped newlines.
        const doc = r.data as { content?: unknown; kind?: unknown; approved?: unknown } | undefined;
        if (doc && typeof doc.content === "string" && !r.message)
          out(
            `${doc.content}\n\n${dim(`— ${String(doc.kind ?? "")}${doc.approved ? " · approved" : " · not approved yet"}`)}`,
          );
        else if (r.data !== undefined && !r.message) out(JSON.stringify(r.data, null, 2));
        return 0;
      },
    });
  }
}
