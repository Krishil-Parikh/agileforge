// Checks local prerequisites for developing/running AgileForge.
// Usage: bun scripts/dev-prereqs.ts [--pull]
//   --pull  pulls the recommended Ollama coding model if it is missing.
// Never fails because an embedding model is missing: embeddings have a fallback chain (docs/plan/phase-02-llm.md).
import { totalmem } from "node:os";

const OLLAMA = process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434";
const ramGb = totalmem() / 1024 ** 3;
const recommended =
  ramGb >= 48 ? "qwen2.5-coder:32b" : ramGb >= 24 ? "qwen2.5-coder:14b" : "qwen2.5-coder:7b";
const EMBED_FAMILIES = ["nomic-bert", "bert", "xlm-roberta", "gemma-embedding"];

interface OllamaModel {
  name: string;
  details?: { family?: string; families?: string[] };
}

async function ollamaModels(): Promise<OllamaModel[] | null> {
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    return ((await r.json()) as { models: OllamaModel[] }).models;
  } catch {
    return null;
  }
}

const isEmbed = (m: OllamaModel) =>
  /embed|minilm|bge|e5-/i.test(m.name) ||
  [m.details?.family, ...(m.details?.families ?? [])].some((f) => f && EMBED_FAMILIES.includes(f));

const rows: Array<[string, string, string]> = [];
const models = await ollamaModels();
rows.push([
  "ollama",
  models ? `reachable at ${OLLAMA}` : "NOT reachable (run `ollama serve`)",
  models ? "ok" : "missing",
]);
const chat = models?.filter((m) => !isEmbed(m)) ?? [];
const embeds = models?.filter(isEmbed) ?? [];
rows.push([
  "coding model",
  chat.map((m) => m.name).join(", ") || `none (recommended ${recommended})`,
  chat.length ? "ok" : "missing",
]);
const gemini = Boolean(process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY);
rows.push(["GEMINI_API_KEY", gemini ? "set" : "not set", gemini ? "ok" : "optional"]);
const tier = embeds.length
  ? `ollama:${embeds[0]!.name}`
  : gemini
    ? "google:gemini-embedding-001"
    : "local ONNX (asks before download) or no_embeddings";
rows.push(["embeddings", tier, "ok"]);
rows.push(["RAM", `${ramGb.toFixed(1)} GB`, "ok"]);

for (const [k, v, s] of rows)
  console.log(`${s === "ok" ? "✓" : s === "optional" ? "○" : "✕"} ${k.padEnd(16)} ${v}`);

if (process.argv.includes("--pull") && models && !chat.length) {
  console.log(`pulling ${recommended} …`);
  const p = Bun.spawnSync(["ollama", "pull", recommended], { stdout: "inherit", stderr: "inherit" });
  process.exit(p.exitCode ?? 1);
}
