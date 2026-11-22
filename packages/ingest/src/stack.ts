// Stack detection (plan P7-02, TA §14.3): languages, frameworks, test runners, CI, databases → stack_tags.
// Pure file/manifest inspection — no LLM.
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

export interface StackReport {
  languages: Record<string, number>; // language → file count
  tags: string[];
  manifests: string[];
  lanes: Record<string, string[]>; // frontend | backend | data | infra → tags
}

const LANG: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".rb": "ruby",
  ".php": "php",
  ".cs": "csharp",
  ".swift": "swift",
  ".c": "c",
  ".cpp": "cpp",
  ".sql": "sql",
  ".dart": "dart",
  ".vue": "vue",
  ".svelte": "svelte",
  ".scala": "scala",
  ".ipynb": "jupyter",
};

const NPM: Array<[RegExp, string]> = [
  [/^next$/, "nextjs"],
  [/^react$/, "react"],
  [/^vue$/, "vue"],
  [/^svelte$|^@sveltejs\/kit$/, "svelte"],
  [/^@angular\/core$/, "angular"],
  [/^express$/, "express"],
  [/^fastify$/, "fastify"],
  [/^hono$/, "hono"],
  [/^@nestjs\/core$/, "nestjs"],
  [/^prisma$|^@prisma\/client$/, "prisma"],
  [/^drizzle-orm$/, "drizzle"],
  [/^pg$|^postgres$/, "postgres"],
  [/^mysql2?$/, "mysql"],
  [/^mongodb$|^mongoose$/, "mongodb"],
  [/^redis$|^ioredis$/, "redis"],
  [/^tailwindcss$/, "tailwind"],
  [/^vitest$/, "vitest"],
  [/^jest$/, "jest"],
  [/^@playwright\/test$/, "playwright"],
  [/^vite$/, "vite"],
  [/^electron$/, "electron"],
  [/^react-native$/, "react-native"],
  [/^graphql$/, "graphql"],
  [/^stripe$/, "stripe"],
  [/^@trpc\/server$/, "trpc"],
  [/^sqlite3$|^better-sqlite3$/, "sqlite"],
];
const PY: Array<[RegExp, string]> = [
  [/^fastapi$/, "fastapi"],
  [/^django$/, "django"],
  [/^flask$/, "flask"],
  [/^pytest$/, "pytest"],
  [/^sqlalchemy$/, "sqlalchemy"],
  [/^psycopg2?(-binary)?$|^asyncpg$/, "postgres"],
  [/^pandas$/, "pandas"],
  [/^numpy$/, "numpy"],
  [/^torch$/, "pytorch"],
  [/^scikit-learn$|^sklearn$/, "sklearn"],
  [/^pydantic$/, "pydantic"],
  [/^celery$/, "celery"],
  [/^redis$/, "redis"],
  [/^streamlit$/, "streamlit"],
  [/^polars$/, "polars"],
];

const LANE: Record<string, string> = {
  nextjs: "frontend",
  react: "frontend",
  vue: "frontend",
  svelte: "frontend",
  angular: "frontend",
  tailwind: "frontend",
  vite: "frontend",
  playwright: "frontend",
  "react-native": "frontend",
  electron: "frontend",
  express: "backend",
  fastify: "backend",
  hono: "backend",
  nestjs: "backend",
  fastapi: "backend",
  django: "backend",
  flask: "backend",
  graphql: "backend",
  trpc: "backend",
  stripe: "backend",
  go: "backend",
  rust: "backend",
  java: "backend",
  postgres: "data",
  mysql: "data",
  mongodb: "data",
  redis: "data",
  sqlite: "data",
  prisma: "data",
  drizzle: "data",
  sqlalchemy: "data",
  pandas: "data",
  numpy: "data",
  pytorch: "data",
  sklearn: "data",
  polars: "data",
  jupyter: "data",
  docker: "infra",
  "docker-compose": "infra",
  kubernetes: "infra",
  terraform: "infra",
  "github-actions": "infra",
  "gitlab-ci": "infra",
  celery: "infra",
};

function readJson(p: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function detectStack(repo: string, files: string[]): StackReport {
  const languages: Record<string, number> = {};
  const tags = new Set<string>();
  const manifests: string[] = [];
  for (const f of files) {
    const l = LANG[extname(f).toLowerCase()];
    if (l) languages[l] = (languages[l] ?? 0) + 1;
  }
  for (const [l, n] of Object.entries(languages)) if (n >= 2 || Object.keys(languages).length === 1) tags.add(l);
  for (const f of files.filter((x) => /(^|\/)package\.json$/.test(x) && !x.includes("node_modules"))) {
    manifests.push(f);
    const pkg = readJson(join(repo, f));
    const deps = Object.keys({ ...(pkg?.dependencies as object), ...(pkg?.devDependencies as object) });
    for (const d of deps) for (const [re, t] of NPM) if (re.test(d)) tags.add(t);
    if (existsSync(join(repo, f.replace(/package\.json$/, "bun.lock")))) tags.add("bun");
  }
  for (const f of files.filter((x) => /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|Pipfile)$/.test(x))) {
    manifests.push(f);
    const text = readFileSync(join(repo, f), "utf8").toLowerCase();
    for (const m of text.matchAll(/^\s*"?([a-z0-9_.-]+)/gm)) for (const [re, t] of PY) if (re.test(m[1]!)) tags.add(t);
  }
  for (const f of files) {
    if (/(^|\/)go\.mod$/.test(f)) manifests.push(f), tags.add("go");
    if (/(^|\/)Cargo\.toml$/.test(f)) manifests.push(f), tags.add("rust");
    if (/(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/.test(f)) manifests.push(f), tags.add("java");
    if (/(^|\/)Dockerfile$/.test(f)) tags.add("docker");
    if (/(^|\/)(docker-)?compose\.ya?ml$/.test(f)) tags.add("docker-compose");
    if (/^\.github\/workflows\/.+\.ya?ml$/.test(f)) tags.add("github-actions");
    if (/^\.gitlab-ci\.yml$/.test(f)) tags.add("gitlab-ci");
    if (/\.tf$/.test(f)) tags.add("terraform");
    if (/(^|\/)(k8s|kubernetes|helm)\//.test(f)) tags.add("kubernetes");
    if (/(^|\/)migrations?\//.test(f)) tags.add("migrations");
    if (/(^|\/)(pytest\.ini|conftest\.py)$/.test(f)) tags.add("pytest");
  }
  const lanes: Record<string, string[]> = {};
  for (const t of tags) {
    const lane = LANE[t];
    if (lane) lanes[lane] = [...(lanes[lane] ?? []), t];
  }
  return { languages, tags: [...tags].sort(), manifests, lanes };
}
