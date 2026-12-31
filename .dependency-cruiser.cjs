// Module boundary rules (TA §6.3 / §6.4). Arrows in §6.3 = "may import"; anything else is forbidden.
/** Allowed direct workspace edges. `shared` is allowed everywhere. */
const ALLOWED = {
  shared: [],
  llm: [],
  kernel: [],
  store: [],
  events: ["store"],
  policy: ["kernel"],
  sandbox: ["kernel"],
  tools: ["kernel", "policy", "sandbox"],
  harness: ["llm", "tools", "events"],
  memory: ["store", "llm", "graphify"],
  agents: ["harness", "memory"],
  a2a: ["events"],
  gitops: ["kernel"],
  graphify: [],
  ingest: ["memory", "gitops", "graphify"],
  contracts: ["store"],
  scheduler: ["contracts"],
  qa: ["gitops"],
  docs: ["store"],
  agile: ["scheduler", "docs"],
  checkpoints: ["gitops", "store"],
  env: ["policy"],
  telemetry: ["events"],
  orchestrator: ["agile", "qa", "checkpoints", "env", "ingest", "a2a", "telemetry"],
};
const APPS = {
  worker: ["agents", "a2a"],
  daemon: ["orchestrator"],
  tui: ["events"],
  cli: ["events"],
  gateway: ["events"],
};
// Transitive closure: a package may use what its allowed deps re-export only via their front door,
// but direct imports must be on an allowed edge. We allow direct edges to the transitive closure so
// e.g. orchestrator can use `store` types it receives without re-export gymnastics.
function closure(map, name, seen = new Set()) {
  for (const d of map[name] ?? ALLOWED[name] ?? []) {
    if (!seen.has(d)) { seen.add(d); closure(ALLOWED, d, seen); }
  }
  return seen;
}
const ALL = Object.keys(ALLOWED);
const edgeRules = [];
for (const [name] of Object.entries(ALLOWED)) {
  const ok = closure(ALLOWED, name); ok.add("shared"); ok.add(name);
  const banned = ALL.filter((p) => !ok.has(p));
  if (banned.length) edgeRules.push({
    name: `edge-${name}`, severity: "error", comment: `packages/${name} may only import: ${[...ok].join(", ")}`,
    from: { path: `^packages/${name}/` }, to: { path: `^packages/(${banned.join("|")})/` },
  });
}
for (const [name, deps] of Object.entries(APPS)) {
  const ok = closure(APPS, name); ok.add("shared");
  if (["tui", "cli", "gateway"].includes(name)) { ok.clear(); ok.add("events"); ok.add("shared"); }
  const banned = ALL.filter((p) => !ok.has(p));
  if (banned.length) edgeRules.push({
    name: `edge-app-${name}`, severity: "error", comment: `apps/${name} may only import: ${[...ok].join(", ")}`,
    from: { path: `^apps/${name}/` }, to: { path: `^packages/(${banned.join("|")})/` },
  });
}
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "llm-sdks-only-in-llm",
      comment: "Only packages/llm may import model provider SDKs (P2: one LLM folder).",
      severity: "error",
      from: { pathNot: "^(packages/llm|vendor/pi)/" },
      to: { path: "node_modules/(@anthropic-ai/sdk|openai|@google/genai|ollama|@huggingface/transformers|@earendil-works/pi-ai)/" },
    },
    {
      name: "only-import-package-front-doors",
      comment: "Import other packages via their index.ts, never deep paths.",
      severity: "error",
      from: { path: "^(packages|apps)/([^/]+)/" },
      to: { path: "^packages/([^/]+)/src/(?!index\.ts$)", pathNot: "^packages/$2/" },
    },
    { name: "no-apps-from-packages", severity: "error", from: { path: "^packages/" }, to: { path: "^apps/" } },
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
    ...edgeRules,
  ],
  options: {
    tsConfig: { fileName: "tsconfig.json" },
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^vendor/|^apps/web/|^\.upstream/|node_modules)" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "bun", "default"] },
  },
};
