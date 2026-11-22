// `no_graphify` fallback (plan P7-05): a real tree-sitter symbol graph built with web-tree-sitter and the
// prebuilt grammars in tree-sitter-wasms. Produces the same node-link shape Graphify writes, so every graph
// consumer (tools, retrieval hints, TUI) works unchanged. Nodes: files and definitions. Edges: contains,
// imports (file→file when resolvable), calls (by name, resolved to a unique definition), inherits.
// Communities are directories (Graphify would run Leiden; directory clusters are the honest cheap stand-in).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, posix } from "node:path";
import type { GraphEdge, GraphJson, GraphNode } from "@agileforge/memory";

const require = createRequire(import.meta.url);

const GRAMMAR: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".rb": "ruby",
  ".php": "php",
  ".cs": "c_sharp",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".hpp": "cpp",
  ".swift": "swift",
  ".scala": "scala",
};
export const CODE_EXTENSIONS = new Set(Object.keys(GRAMMAR));

/** Definition node types → our kind. Covers the grammars above; unknown types are ignored. */
const DEF: Record<string, string> = {
  function_declaration: "function",
  generator_function_declaration: "function",
  function_definition: "function",
  function_item: "function",
  method_definition: "method",
  method_declaration: "method",
  method: "method",
  singleton_method: "method",
  class_declaration: "class",
  class_definition: "class",
  class_specifier: "class",
  class: "class",
  struct_item: "class",
  struct_specifier: "class",
  enum_item: "type",
  enum_declaration: "type",
  trait_item: "interface",
  impl_item: "impl",
  interface_declaration: "interface",
  type_alias_declaration: "type",
  type_declaration: "type",
  module: "module",
  object_declaration: "class",
};
const CALL = new Set([
  "call_expression",
  "call",
  "method_invocation",
  "invocation_expression",
  "function_call_expression",
]);
const IMPORT = new Set([
  "import_statement",
  "import_from_statement",
  "import_declaration",
  "use_declaration",
  "import_spec",
]);

// Minimal structural typing for web-tree-sitter nodes (keeps the dependency's types out of our public API).
interface TsNode {
  type: string;
  text: string;
  startPosition: { row: number };
  namedChildren: TsNode[];
  childForFieldName(name: string): TsNode | null;
}
interface TsParser {
  setLanguage(l: unknown): void;
  parse(src: string): { rootNode: TsNode; delete?: () => void } | null;
}

let ready: Promise<{ Parser: new () => TsParser; load: (lang: string) => Promise<unknown> }> | undefined;
const langs = new Map<string, Promise<unknown>>();

async function runtime() {
  ready ??= (async () => {
    const mod = (await import("web-tree-sitter")) as unknown as {
      Parser: { init(): Promise<void> } & (new () => TsParser);
      Language: { load(p: string): Promise<unknown> };
    };
    await mod.Parser.init();
    return {
      Parser: mod.Parser,
      load: (lang: string) => {
        let p = langs.get(lang);
        if (!p) {
          p = mod.Language.load(require.resolve(`tree-sitter-wasms/out/tree-sitter-${lang}.wasm`));
          langs.set(lang, p);
        }
        return p;
      },
    };
  })();
  return ready;
}

function nameOf(n: TsNode): string | null {
  const f = n.childForFieldName("name") ?? n.childForFieldName("declarator");
  if (f) {
    const inner = f.childForFieldName("declarator") ?? f;
    const id =
      inner.type.includes("identifier") || inner.type === "name"
        ? inner
        : inner.namedChildren.find((c) => /identifier|name/.test(c.type));
    return (id ?? inner).text.split("(")[0]!.trim() || null;
  }
  const id = n.namedChildren.find((c) => /identifier|constant|name/.test(c.type));
  return id?.text ?? null;
}

function calleeOf(n: TsNode): string | null {
  const f =
    n.childForFieldName("function") ??
    n.childForFieldName("name") ??
    n.childForFieldName("method") ??
    n.namedChildren[0];
  if (!f) return null;
  const t = f.text;
  const last = t.split(/[.:>]+/).pop() ?? t;
  return /^[A-Za-z_$][\w$]*$/.test(last) ? last : null;
}

function importSpec(n: TsNode): string | null {
  const s = n.childForFieldName("source") ?? n.namedChildren.find((c) => /string/.test(c.type));
  if (s) return s.text.replace(/^['"`]|['"`]$/g, "");
  const m =
    n.childForFieldName("module_name") ??
    n.childForFieldName("path") ??
    n.namedChildren.find((c) => /dotted_name|scoped_identifier/.test(c.type));
  return m?.text ?? null;
}

const community = (file: string) =>
  file
    .split("/")
    .slice(0, Math.min(2, file.split("/").length - 1))
    .join("/") || ".";

export interface ExtractOptions {
  maxFileBytes?: number;
  onProgress?: (done: number, total: number) => void;
}

/** Build the symbol graph for `files` (repo-relative posix paths) under `root`. */
export async function extractGraph(root: string, files: string[], opts: ExtractOptions = {}): Promise<GraphJson> {
  const rt = await runtime();
  const parser = new rt.Parser();
  const nodes: GraphNode[] = [];
  const links: GraphEdge[] = [];
  const defsByName = new Map<string, string[]>();
  const calls: Array<{ from: string; name: string }> = [];
  const imports: Array<{ from: string; spec: string; file: string }> = [];
  const fileIds = new Map<string, string>();
  const code = files.filter((f) => CODE_EXTENSIONS.has(extname(f).toLowerCase()));
  let done = 0;
  for (const file of code) {
    const src = readFileSync(join(root, file), "utf8");
    if (src.length > (opts.maxFileBytes ?? 400_000)) continue;
    const lang = GRAMMAR[extname(file).toLowerCase()]!;
    try {
      parser.setLanguage(await rt.load(lang));
    } catch {
      continue; // grammar missing or ABI mismatch: skip the file, keep going
    }
    const tree = parser.parse(src);
    if (!tree) continue;
    const fid = `file:${file}`;
    fileIds.set(file, fid);
    nodes.push({ id: fid, label: posix.basename(file), kind: "file", file, community: community(file) });
    const walk = (n: TsNode, owner: string, depth: number) => {
      let here = owner;
      const kind = DEF[n.type];
      if (kind && depth < 40) {
        const name = nameOf(n);
        if (name && name.length < 120) {
          const id = `${file}#${name}@${n.startPosition.row + 1}`;
          nodes.push({ id, label: name, kind, file, line: n.startPosition.row + 1, community: community(file) });
          links.push({ source: owner, target: id, relation: "contains" });
          defsByName.set(name, [...(defsByName.get(name) ?? []), id]);
          here = id;
          const sup =
            n.childForFieldName("superclass") ??
            n.namedChildren.find(
              (c) => /heritage|superclass|argument_list|extends/.test(c.type) && n.type.startsWith("class"),
            );
          const base = sup?.text.match(/[A-Za-z_$][\w$]*/g)?.filter((w) => w !== "extends" && w !== "implements")[0];
          if (base) calls.push({ from: id, name: `^${base}` });
        }
      } else if (CALL.has(n.type)) {
        const c = calleeOf(n);
        if (c) calls.push({ from: here, name: c });
      } else if (IMPORT.has(n.type)) {
        const s = importSpec(n);
        if (s) imports.push({ from: fid, spec: s, file });
      }
      for (const ch of n.namedChildren) walk(ch, here, depth + 1);
    };
    walk(tree.rootNode, fid, 0);
    tree.delete?.();
    opts.onProgress?.(++done, code.length);
  }
  // Resolve calls to a unique definition (ambiguous names are skipped rather than guessed).
  const seen = new Set<string>();
  for (const c of calls) {
    const inherits = c.name.startsWith("^");
    const targets = defsByName.get(inherits ? c.name.slice(1) : c.name);
    if (!targets || targets.length !== 1 || targets[0] === c.from) continue;
    const key = `${c.from}>${targets[0]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ source: c.from, target: targets[0]!, relation: inherits ? "inherits" : "calls" });
  }
  // Resolve relative imports to files in the graph.
  const known = new Set(fileIds.keys());
  for (const im of imports) {
    if (!im.spec.startsWith(".")) continue;
    const base = posix.normalize(posix.join(posix.dirname(im.file), im.spec));
    const cand = [
      base,
      ...[".ts", ".tsx", ".js", ".jsx", ".py", "/index.ts", "/index.js", "/__init__.py"].map((e) => base + e),
      base.replace(/\.js$/, ".ts"),
    ];
    const hit = cand.find((c) => known.has(c));
    if (hit) links.push({ source: im.from, target: fileIds.get(hit)!, relation: "imports" });
  }
  return { producer: "tree-sitter", nodes, links };
}

export const _test = { community, dirname };
