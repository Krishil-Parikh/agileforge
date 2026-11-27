// Evidence citations must point at something real (found on a live run: a debater "cited" doc:architecture.md,
// src/static/app.js and streamEngine.ts in a brand-new empty project). A citation resolves when:
//   file:<path>[:line]  → the path exists in the project repo
//   doc:<name>          → an uploaded document (basename, with or without extension), a generated doc
//                         (prd / ta / technical_approach / design), or the kickoff brief
//   dataset:<name>      → an uploaded dataset (basename, with or without extension)
//   memory:<note>       → a note in the team vault (.team-memory, basename match)
//   graph:<node>        → the code graph mentions it
//   constraint:<text>   → always (constraints are free text from the wizard and the brief)
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, normalize } from "node:path";

export interface EvidenceSources {
  repo: string;
  documents: readonly string[];
  datasets: readonly string[];
  vault?: string;
  graphFile?: string;
}

const GENERATED_DOCS = new Set(["prd", "ta", "technical_approach", "technical-approach", "design", "kickoff", "brief"]);
/** Last path segment for either separator (uploaded paths are stored as given, e.g. C:\in\notes.md). */
const leaf = (p: string) => p.split(/[\\/]/).pop() ?? p;
const stem = (p: string) => basename(leaf(p), extname(leaf(p))).toLowerCase();
const names = (files: readonly string[]) => new Set(files.flatMap((f) => [leaf(f).toLowerCase(), stem(f)]));

function vaultNotes(dir: string | undefined, depth = 0, out = new Set<string>()): Set<string> {
  if (!dir || depth > 4 || !existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    try {
      if (statSync(p).isDirectory()) vaultNotes(p, depth + 1, out);
      else if (e.endsWith(".md")) {
        out.add(e.toLowerCase());
        out.add(stem(e));
      }
    } catch {}
  }
  return out;
}

/** Build a citation checker over one project's real sources (computed once; cheap per call). */
export function evidenceVerifier(src: EvidenceSources): (ref: string) => boolean {
  const docs = names(src.documents);
  const datasets = names(src.datasets);
  let notes: Set<string> | null = null;
  let graph: string | null = null;
  return (ref) => {
    const i = ref.indexOf(":");
    if (i < 0) return false;
    const kind = ref.slice(0, i);
    const target = ref.slice(i + 1).trim();
    if (!target) return false;
    const key = leaf(target).toLowerCase();
    switch (kind) {
      case "constraint":
        return true;
      case "file": {
        const path = target.replace(/:\d+(?:-\d+)?$/, "");
        const abs = normalize(join(src.repo, path));
        return abs.startsWith(normalize(src.repo)) && existsSync(abs);
      }
      case "doc":
        return docs.has(key) || docs.has(stem(key)) || GENERATED_DOCS.has(stem(key));
      case "dataset":
        return datasets.has(key) || datasets.has(stem(key));
      case "memory":
        notes ??= vaultNotes(src.vault);
        return notes.has(key) || notes.has(stem(key));
      case "graph":
        if (graph === null)
          graph = src.graphFile && existsSync(src.graphFile) ? readFileSync(src.graphFile, "utf8") : "";
        return graph.length > 0 && graph.includes(target);
      default:
        return false;
    }
  };
}
