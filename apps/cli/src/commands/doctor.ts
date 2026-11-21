import type { DaemonClient, EnvReport } from "@agileforge/events";
import { bold, dim, green, red, statusGlyph, table, yellow } from "../table.ts";

export function renderEnv(env: EnvReport): string {
  const out: string[] = [];
  out.push(bold("Machine"));
  out.push(
    `  ${env.os}/${env.arch} · ${env.shell} · ${env.cpus} CPUs · ${env.ramGb} GB RAM${env.diskFreeGb !== null ? ` · ${env.diskFreeGb} GB free` : ""}`,
  );
  out.push("");
  out.push(bold("Toolchain"));
  out.push(
    table(
      ["check", "needed", "found", "status", "note"],
      env.checks.map((c) => [
        c.label,
        c.needed,
        c.found ? `${c.found}${c.version ? ` ${c.version}` : ""}` : dim("—"),
        statusGlyph(c.status),
        c.detail ?? "",
      ]),
    ),
  );
  out.push("");
  out.push(bold("Model providers"));
  out.push(
    table(
      ["provider", "status", "models"],
      env.llm.providers.map((p) => [
        p.id,
        p.available ? green("✓ available") : yellow("○ not configured"),
        p.models.slice(0, 6).join(", ") + (p.models.length > 6 ? ` (+${p.models.length - 6})` : ""),
      ]),
    ),
  );
  out.push(
    `  keys present: ${env.llm.keysPresent.length ? env.llm.keysPresent.join(", ") : dim("none (set GEMINI_API_KEY to enable Gemini)")}`,
  );
  out.push("");
  out.push(bold("Profiles"));
  out.push(
    table(
      ["profile", "resolves to"],
      Object.entries(env.llm.profiles).map(([k, v]) => [k, v === "unavailable" ? red("✕ unavailable") : v]),
    ),
  );
  out.push("");
  const e = env.llm.embedder;
  out.push(
    `${bold("Embeddings")}  ${e.tier === "none" ? yellow(`◐ none → degraded mode no_embeddings (keyword + graph retrieval). ${e.reason ?? ""}`) : green(`✓ ${e.tier}: ${e.model}`)}`,
  );
  if (env.degradedModes.length) out.push(`${bold("Degraded modes")}  ${env.degradedModes.join(", ")}`);
  return out.join("\n");
}

export async function doctor(client: DaemonClient, args: string[]): Promise<number> {
  const env = await client.get<EnvReport>(`/env${args.includes("--fresh") ? "?fresh=1" : ""}`);
  if (args.includes("--json")) console.log(JSON.stringify(env, null, 2));
  else console.log(renderEnv(env));
  const core = env.checks.filter((c) => c.neededBy.includes("core") && c.status !== "ok");
  return core.length ? 1 : 0;
}
