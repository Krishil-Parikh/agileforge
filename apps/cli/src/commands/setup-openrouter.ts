// `virtualpod setup --openrouter [--model <id>]`: try every key from OPENROUTER_API_KEY in `.env` on the model, put
// that model first for all agents, and restart the background service.
import { type DaemonClient, stop } from "@agileforge/events";
import { bold, dim, green, red, yellow } from "../table.ts";

export interface KeyCheck {
  key: number;
  state: "works" | "rate_limited" | "no_credits" | "rejected" | "no_answer";
  detail?: string;
}

const STATE: Record<KeyCheck["state"], string> = {
  works: "works",
  rate_limited: "rate limited right now",
  no_credits: "not enough credits for this model",
  rejected: "refused by OpenRouter",
  no_answer: "no answer",
};

export function keyLine(k: KeyCheck): string {
  const mark = k.state === "works" ? green("✓") : k.state === "rejected" ? red("✗") : yellow("!");
  return `${mark} key ${k.key}: ${STATE[k.state]}${k.detail ? dim(` (${k.detail})`) : ""}`;
}

export async function setupOpenRouter(
  connect: () => Promise<DaemonClient>,
  model: string | undefined,
  out: (s: string) => void = (s) => console.log(s),
): Promise<number> {
  // A running service may have been started before the .env file was written; it reads the file on each request.
  const client = await connect();
  out(dim("trying each OpenRouter key…"));
  try {
    const r = await client.post<{ chain: string[]; keys: KeyCheck[] }>("/setup/openrouter", model ? { model } : {});
    for (const k of r.keys) out(`  ${keyLine(k)}`);
    out(`${green("✓")} models, in order: ${r.chain.join(", ")}`);
    if (!r.keys.some((k) => k.state === "works"))
      out(yellow("  No key can use this model right now, so the next model in the list answers until one can."));
  } catch (e) {
    out(red(`✗ ${e instanceof Error ? e.message : String(e)}`));
    return 1;
  }
  out(dim("restarting the background service so it uses the new settings…"));
  await stop();
  await connect();
  out(`${green("✓")} ready. Type ${bold("virtualpod")} to open the app.`);
  return 0;
}
