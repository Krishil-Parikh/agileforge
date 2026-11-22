// Points vendored pi packages' exports at their TypeScript sources so Bun can load them without a build.
// Keeps only the runtime deps AgileForge's providers need (Gemini + OpenAI-compatible for Ollama).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const KEEP = new Set([
  "@google/genai",
  "openai",
  "partial-json",
  "@earendil-works/pi-schema",
  "@earendil-works/pi-telemetry",
  "cross-spawn",
]);
for (const p of ["ai", "schema", "telemetry", "mcp"]) {
  const file = join(import.meta.dir, "..", "vendor", "pi", p, "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  const exp: Record<string, string> = {};
  for (const [k, v] of Object.entries(pkg.exports as Record<string, string | { import: string; source?: string }>)) {
    if (typeof v === "string") {
      exp[k] = v;
      continue;
    }
    exp[k] = v.source ?? v.import.replace("./dist/", "./src/").replace(/\.js$/, ".ts");
  }
  pkg.exports = exp;
  pkg.main = exp["."];
  delete pkg.types;
  delete pkg.scripts;
  delete pkg.devDependencies;
  pkg.private = true;
  const deps: Record<string, string> = {};
  for (const [k, v] of Object.entries((pkg.dependencies ?? {}) as Record<string, string>)) {
    if (KEEP.has(k)) deps[k] = k.startsWith("@earendil-works/") ? "workspace:*" : v;
  }
  pkg.dependencies = deps;
  writeFileSync(file, JSON.stringify(pkg, null, "\t") + "\n");
}
