// Port of graphify/detect.py (the parts the pipeline needs): enumerate the corpus, honouring .gitignore (via
// `git ls-files` when the root is a repo) plus .graphifyignore and the default noise directories; group files by
// category; count words; warn when the corpus is too small for a graph to add value.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileCategory } from "./extract/languages.ts";

export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "build",
  "target",
  ".next",
  ".nuxt",
  "coverage",
  ".agileforge",
  "graphify-out",
  ".team-memory",
  "vendor",
  ".upstream",
  ".idea",
  ".vscode",
  ".tox",
  ".mypy_cache",
]);

export interface Detection {
  scan_root: string;
  files: { code: string[]; document: string[]; paper: string[]; image: string[] };
  unclassified: string[];
  total_files: number;
  total_words: number;
  warning?: string;
}

function globToRe(g: string): RegExp {
  const esc = g
    .trim()
    .replace(/^\//, "")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`(^|/)${esc}(/|$)`);
}

function listFiles(root: string): string[] {
  if (existsSync(join(root, ".git"))) {
    const r = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      windowsHide: true,
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (r.exitCode === 0) return r.stdout.toString().split("\0").filter(Boolean);
  }
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(join(d, e.name));
      } else out.push(relative(root, join(d, e.name)).split(sep).join("/"));
    }
  };
  walk(root);
  return out;
}

export function detect(root: string, opts: { exclude?: string[] } = {}): Detection {
  const ignoreFile = join(root, ".graphifyignore");
  const patterns = [
    ...(existsSync(ignoreFile)
      ? readFileSync(ignoreFile, "utf8")
          .split(/\r?\n/)
          .filter((l) => l.trim() && !l.startsWith("#"))
      : []),
    ...(opts.exclude ?? []),
  ].map(globToRe);
  const files = { code: [] as string[], document: [] as string[], paper: [] as string[], image: [] as string[] };
  const unclassified: string[] = [];
  let words = 0;
  for (const f of listFiles(root).sort()) {
    const parts = f.split("/");
    if (parts.slice(0, -1).some((p) => SKIP_DIRS.has(p))) continue;
    if (patterns.some((re) => re.test(f))) continue;
    let size = 0;
    try {
      size = statSync(join(root, f)).size;
    } catch {
      continue;
    }
    const cat = fileCategory(f);
    if (cat === "other") {
      unclassified.push(f);
      continue;
    }
    files[cat].push(f);
    if ((cat === "code" || cat === "document") && size < 2_000_000)
      words += readFileSync(join(root, f), "utf8").split(/\s+/).filter(Boolean).length;
  }
  const total = files.code.length + files.document.length + files.paper.length + files.image.length;
  const det: Detection = { scan_root: root, files, unclassified, total_files: total, total_words: words };
  if (total < 3 || words < 500)
    det.warning = `Corpus is small (${total} files, ~${words} words) — a graph may add little over reading the files.`;
  return det;
}
