// Port of the shared tree-sitter extractor (graphify/extractors/engine.py + the Python/JS rationale walkers in
// extract.py). Per file it emits Graphify's node/edge records:
//   file node   id=make_id(stem)              label=<basename>        type=file
//   class       id=make_id(stem|owner, Name)  label=Name              relation file|owner -contains-> class
//   function    id=make_id(stem, name)        label=name()            relation file -contains-> fn
//   method      id=make_id(classId, name)     label=.name()           relation class -method-> m
//   rationale   id=make_id(stem,"rationale",L) file_type=rationale    relation rationale -rationale_for-> owner
// plus unresolved call/import/inheritance facts that `resolve()` turns into edges across the corpus with
// Graphify's confidence rules: same-file / self-qualified → EXTRACTED, unique cross-file name → INFERRED,
// several candidates but one in an imported file → INFERRED, otherwise left unlinked (never guessed).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, posix } from "node:path";
import type { Extraction, GEdge, GNode } from "../graph.ts";
import { fileStem, makeId } from "../ids.ts";
import { LANGS, type LangSpec } from "./languages.ts";

const require = createRequire(import.meta.url);

interface TsNode {
  type: string;
  text: string;
  startPosition: { row: number };
  namedChildren: TsNode[];
  parent: TsNode | null;
  previousNamedSibling: TsNode | null;
  childForFieldName(name: string): TsNode | null;
}
interface TsParser {
  setLanguage(l: unknown): void;
  parse(src: string): { rootNode: TsNode; delete?: () => void } | null;
}

let runtime: Promise<{ Parser: new () => TsParser; load: (g: string) => Promise<unknown> }> | undefined;
const grammars = new Map<string, Promise<unknown>>();

async function ts() {
  runtime ??= (async () => {
    const mod = (await import("web-tree-sitter")) as unknown as {
      Parser: { init(): Promise<void> } & (new () => TsParser);
      Language: { load(p: string): Promise<unknown> };
    };
    await mod.Parser.init();
    return {
      Parser: mod.Parser,
      load: (g: string) => {
        let p = grammars.get(g);
        if (!p) {
          p = mod.Language.load(require.resolve(`tree-sitter-wasms/out/tree-sitter-${g}.wasm`));
          grammars.set(g, p);
        }
        return p;
      },
    };
  })();
  return runtime;
}

/** Facts the per-file pass can't resolve alone (cross-file names). */
export interface PendingRefs {
  calls: Array<{ from: string; name: string; receiver: "self" | "other" | "none"; line: number; owner?: string }>;
  imports: Array<{
    spec: string;
    line: number;
    names: string[];
    typeOnly: boolean;
    deferred: boolean;
    reExport: boolean;
  }>;
  bases: Array<{ from: string; name: string; relation: "extends" | "implements"; line: number }>;
}

export interface FileExtraction extends Extraction {
  file: string;
  fileId: string;
  defs: Array<{ id: string; name: string; kind: string; owner?: string }>;
  pending: PendingRefs;
}

export const RATIONALE_PREFIXES = ["NOTE:", "IMPORTANT:", "HACK:", "WHY:", "RATIONALE:", "TODO:", "FIXME:"];

/** _shorten_rationale_label: collapse whitespace first, then cut on a word boundary (≤ 80 chars). */
export function shortenRationale(text: string, max = 80): string {
  const t = text
    .replace(/\s*\*\/\s*$/, "")
    .replace(/^\s*(\/\*\*?|\*\/|\*|\/\/+|#+|"""|''')\s?/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length <= max) return t.replace(/\.+$/, "");
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[.,;:]+$/, "")}…`;
}

function nameOf(n: TsNode): string | null {
  const f = n.childForFieldName("name") ?? n.childForFieldName("declarator") ?? n.childForFieldName("type");
  if (f) {
    let inner: TsNode = f;
    for (let i = 0; i < 4 && !/identifier|name$|constant/.test(inner.type); i++) {
      const next =
        inner.childForFieldName("declarator") ??
        inner.childForFieldName("name") ??
        inner.namedChildren.find((c) => /identifier|name/.test(c.type));
      if (!next) break;
      inner = next;
    }
    const t = inner.text.split(/[(<\s]/)[0]!.trim();
    return /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(t) ? t : null;
  }
  const id = n.namedChildren.find((c) => /^(identifier|type_identifier|constant|name|simple_identifier)$/.test(c.type));
  return id?.text ?? null;
}

function callee(n: TsNode): { name: string; receiver: "self" | "other" | "none" } | null {
  const f =
    n.childForFieldName("function") ??
    n.childForFieldName("name") ??
    n.childForFieldName("method") ??
    n.childForFieldName("constructor") ??
    n.childForFieldName("type") ??
    n.childForFieldName("macro") ??
    n.namedChildren[0];
  if (!f) return null;
  const text = f.text.replace(/\s+/g, "");
  const m = /^(?:(.*?)(?:\.|::|->|\?\.))?([\p{L}_$][\p{L}\p{N}_$]*)!?$/u.exec(text);
  if (!m) return null;
  const recv = m[1];
  const obj = n.childForFieldName("object")?.text;
  const r = recv ?? obj;
  return {
    name: m[2]!,
    receiver: r === undefined || r === "" ? "none" : /^(this|self|Self|super)$/.test(r) ? "self" : "other",
  };
}

function importInfo(n: TsNode): PendingRefs["imports"][number] | null {
  const text = n.text;
  const s =
    n.childForFieldName("source") ??
    n.childForFieldName("path") ??
    n.namedChildren.find((c) => /string|string_literal|interpreted_string_literal|system_lib_string/.test(c.type));
  let spec = s?.text.replace(/^['"`<]|['"`>]$/g, "");
  if (!spec) {
    const mod =
      n.childForFieldName("module_name") ??
      n.namedChildren.find((c) => /dotted_name|scoped_identifier|qualified_name|identifier/.test(c.type));
    spec = mod?.text;
  }
  if (!spec) return null;
  const names = [...text.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)]
    .map((m) => m[1]!)
    .filter((w) => !/^(import|from|export|type|as|default|require|use|using|include)$/.test(w));
  return {
    spec,
    line: n.startPosition.row + 1,
    names,
    typeOnly: /^\s*(import|export)\s+type\b/.test(text),
    deferred: false,
    reExport: n.type === "export_statement",
  };
}

/** Leading doc comment of a declaration (JSDoc / block / line comments directly above it). */
function leadingComment(n: TsNode): { text: string; line: number } | null {
  let target: TsNode = n;
  if (n.parent && /^(export_statement|decorated_definition)$/.test(n.parent.type)) target = n.parent;
  const prev = target.previousNamedSibling;
  if (!prev || prev.type !== "comment") return null;
  if (prev.startPosition.row < target.startPosition.row - 1 - (prev.text.split("\n").length - 1)) return null;
  const text = shortenRationale(prev.text, 400);
  return text.length > 20 ? { text, line: prev.startPosition.row + 1 } : null;
}

function pyDocstring(body: TsNode | null): { text: string; line: number } | null {
  if (!body) return null;
  for (const c of body.namedChildren) {
    if (c.type === "comment") continue;
    if (c.type === "expression_statement") {
      const s = c.namedChildren.find((x) => x.type === "string" || x.type === "concatenated_string");
      if (s) {
        const text = s.text
          .replace(/^[rubf]*("""|'''|"|')/i, "")
          .replace(/("""|'''|"|')$/, "")
          .trim();
        if (text.length > 20) return { text, line: c.startPosition.row + 1 };
      }
    }
    break;
  }
  return null;
}

export async function extractFile(root: string, file: string): Promise<FileExtraction | null> {
  const ext = file.slice(file.lastIndexOf(".")).toLowerCase();
  const spec = LANGS[ext];
  if (!spec) return null;
  const src = readFileSync(join(root, file), "utf8");
  if (src.length > 1_000_000) return null;
  const rt = await ts();
  const parser = new rt.Parser();
  try {
    parser.setLanguage(await rt.load(spec.grammar));
  } catch {
    return null;
  }
  const tree = parser.parse(src);
  if (!tree) return null;
  const stem = fileStem(file);
  const fileId = makeId(stem);
  const nodes: GNode[] = [
    { id: fileId, label: basename(file), file_type: "code", source_file: file, source_location: "L1", type: "file" },
  ];
  const edges: GEdge[] = [];
  const defs: FileExtraction["defs"] = [];
  const pending: PendingRefs = { calls: [], imports: [], bases: [] };
  const seen = new Set([fileId]);
  const loc = (n: TsNode) => `L${n.startPosition.row + 1}`;
  const add = (n: GNode) => {
    if (seen.has(n.id)) return false;
    seen.add(n.id);
    nodes.push(n);
    return true;
  };
  const rationale = (text: string, line: number, owner: string) => {
    const rid = makeId(stem, "rationale", String(line));
    add({
      id: rid,
      label: shortenRationale(text),
      file_type: "rationale",
      source_file: file,
      source_location: `L${line}`,
      rationale: text.slice(0, 2000),
    });
    edges.push({
      source: rid,
      target: owner,
      relation: "rationale_for",
      confidence: "EXTRACTED",
      source_file: file,
      source_location: `L${line}`,
      weight: 1,
    });
  };
  const has = (list: string[] | undefined, t: string) => !!list?.includes(t);

  const walk = (n: TsNode, owner: string, ownerKind: "file" | "class" | "function", depth: number) => {
    if (depth > 60) return;
    let here = owner;
    let hereKind = ownerKind;
    const t = n.type;
    const isClass = has(spec.classes, t) || has(spec.interfaces, t) || has(spec.types, t);
    const isMethod = ownerKind === "class" && has(spec.methods, t);
    const isFn =
      !isMethod && (has(spec.functions, t) || (ownerKind !== "class" && has(spec.methods, t) && spec.grammar === "go"));
    let fnVar = false;
    if (!isClass && !isMethod && !isFn && has(spec.fnVars, t)) {
      const v = n.childForFieldName("value");
      fnVar = !!v && /^(arrow_function|function_expression|function)$/.test(v.type) && ownerKind === "file";
    }
    if (isClass || isMethod || isFn || fnVar) {
      const name = nameOf(n);
      // Go methods: receiver type is the owner (func (s *Server) Start()).
      let methodOwner = owner;
      if (spec.grammar === "go" && t === "method_declaration") {
        const recv = n.childForFieldName("receiver")?.text.match(/\*?\s*([A-Za-z_]\w*)\s*\)?$/)?.[1];
        const ownerId = recv ? makeId(stem, recv) : null;
        if (ownerId && seen.has(ownerId)) methodOwner = ownerId;
      }
      if (spec.grammar === "rust" && t === "impl_item") {
        // impl blocks attach methods to the struct node of the same name.
        const ty = n.childForFieldName("type")?.text.split("<")[0]?.trim();
        const tr = n.childForFieldName("trait")?.text.split("<")[0]?.trim();
        if (ty) {
          const cid = makeId(stem, ty);
          if (!seen.has(cid))
            add({ id: cid, label: ty, file_type: "code", source_file: file, source_location: loc(n), type: "class" });
          if (tr) pending.bases.push({ from: cid, name: tr, relation: "implements", line: n.startPosition.row + 1 });
          for (const c of n.namedChildren) walk(c, cid, "class", depth + 1);
          return;
        }
      }
      if (name) {
        const kind = isClass
          ? has(spec.interfaces, t)
            ? "interface"
            : has(spec.types, t)
              ? "type"
              : "class"
          : isMethod || methodOwner !== owner
            ? "method"
            : "function";
        const ownerIsFile = methodOwner === fileId;
        const id = ownerIsFile ? makeId(stem, name) : makeId(methodOwner, name);
        const label = kind === "method" ? `.${name}()` : kind === "function" ? `${name}()` : name;
        if (add({ id, label, file_type: "code", source_file: file, source_location: loc(n), type: kind })) {
          edges.push({
            source: methodOwner,
            target: id,
            relation: kind === "method" ? "method" : "contains",
            confidence: "EXTRACTED",
            source_file: file,
            source_location: loc(n),
            weight: 1,
          });
          defs.push({ id, name, kind, ...(kind === "method" ? { owner: methodOwner } : {}) });
        }
        const body = n.childForFieldName("body");
        const doc = spec.docstrings ? pyDocstring(body) : leadingComment(n);
        if (doc) rationale(doc.text, doc.line, id);
        if (isClass) {
          const heritage =
            n.childForFieldName("superclass") ??
            n.childForFieldName("superclasses") ??
            n.childForFieldName("interfaces") ??
            n.namedChildren.find((c) =>
              /heritage|extends|superclass|base_class|base_list|delegation_specifier|implements|super_interfaces|argument_list/.test(
                c.type,
              ),
            );
          if (heritage && (!spec.docstrings || heritage.type === "argument_list")) {
            const text = heritage.text;
            const implementsPart = /\bimplements\b([\s\S]*)$/.exec(text)?.[1] ?? "";
            const extendsPart = text.replace(/\bimplements\b[\s\S]*$/, "");
            for (const w of extendsPart.match(/[A-Z_a-z][\w.]*/g) ?? [])
              if (!/^(extends|object|Object|public|private|protected|virtual)$/.test(w))
                pending.bases.push({
                  from: id,
                  name: w.split(".").pop()!,
                  relation: "extends",
                  line: n.startPosition.row + 1,
                });
            for (const w of implementsPart.match(/[A-Z_a-z][\w.]*/g) ?? [])
              pending.bases.push({
                from: id,
                name: w.split(".").pop()!,
                relation: "implements",
                line: n.startPosition.row + 1,
              });
          }
        }
        here = id;
        hereKind = isClass ? "class" : "function";
      }
    } else if (has(spec.calls, t)) {
      const c = callee(n);
      if (c && c.name.length < 120)
        pending.calls.push({
          from: owner,
          name: c.name,
          receiver: c.receiver,
          line: n.startPosition.row + 1,
          ...(ownerKind !== "file" ? { owner } : {}),
        });
    } else if (has(spec.imports, t) && ownerKind === "file") {
      const im = importInfo(n);
      if (im && (n.type !== "export_statement" || /\bfrom\b/.test(n.text))) pending.imports.push(im);
    } else if (t === "call_expression" && /^import$/.test(n.namedChildren[0]?.text ?? "")) {
      const spec2 = n.namedChildren[1]?.text.replace(/^\(?['"`]|['"`]\)?$/g, "");
      if (spec2)
        pending.imports.push({
          spec: spec2,
          line: n.startPosition.row + 1,
          names: [],
          typeOnly: false,
          deferred: true,
          reExport: false,
        });
    }
    if ((t === "import_statement" || t === "export_statement") && spec.grammar !== "python" && ownerKind === "file") {
      // children of an import are not calls/defs; exports wrap declarations, so keep walking those.
      if (t === "import_statement") return;
    }
    for (const ch of n.namedChildren) walk(ch, here, hereKind, depth + 1);
  };
  walk(tree.rootNode, fileId, "file", 0);
  if (spec.docstrings) {
    const ds = pyDocstring(tree.rootNode);
    if (ds) rationale(ds.text, ds.line, fileId);
  }
  // Rationale comments anywhere in the file (# NOTE:, // WHY:, * HACK: …).
  src.split(/\r?\n/).forEach((line, i) => {
    const s = line.trim();
    for (const p of spec.comment) {
      if (!s.startsWith(p)) continue;
      const rest = s.slice(p.length).trim();
      if (RATIONALE_PREFIXES.some((r) => rest.startsWith(r))) {
        rationale(s, i + 1, fileId);
        break;
      }
    }
  });
  tree.delete?.();
  return { file, fileId, nodes, edges, defs, pending };
}

const RESOLVE_EXT = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".cs",
  ".rb",
  ".php",
  ".h",
  ".hpp",
  ".c",
  ".cpp",
];

/** Resolve an import spec to a corpus file (relative paths, TS .js→.ts, python dotted modules, includes). */
export function resolveImport(fromFile: string, spec: string, files: Set<string>): string | null {
  const dir = posix.dirname(fromFile);
  const cands: string[] = [];
  if (spec.startsWith(".")) {
    if (/^\.+[\w.]*$/.test(spec) && !spec.includes("/")) {
      // python relative: from .foo.bar import x
      const dots = /^\.+/.exec(spec)![0].length;
      let base = dir;
      for (let i = 1; i < dots; i++) base = posix.dirname(base);
      const rest = spec.slice(dots).replace(/\./g, "/");
      const b = rest ? posix.join(base, rest) : base;
      cands.push(`${b}.py`, `${b}/__init__.py`);
    } else {
      const b = posix.normalize(posix.join(dir, spec));
      cands.push(
        b,
        ...RESOLVE_EXT.map((e) => b + e),
        ...["/index.ts", "/index.tsx", "/index.js", "/__init__.py", "/mod.rs"].map((e) => b + e),
        b.replace(/\.(m?js|cjs)$/, ".ts"),
        b.replace(/\.js$/, ".tsx"),
      );
    }
  } else if (/^[\w]+(\.[\w]+)+$/.test(spec) || /^\w+$/.test(spec)) {
    const b = spec.replace(/\./g, "/");
    cands.push(`${b}.py`, `${b}/__init__.py`, `src/${b}.py`, `${b}.java`, `${b}.kt`);
    const parts = spec.split(".");
    if (parts.length > 1) cands.push(`${parts.slice(0, -1).join("/")}.py`);
  } else if (/\.(h|hpp)$/.test(spec)) {
    cands.push(posix.normalize(posix.join(dir, spec)), spec, `include/${spec}`, `src/${spec}`);
  }
  for (const c of cands) if (files.has(c)) return c;
  if (spec.includes("::") || spec.startsWith("crate::")) return null;
  return null;
}
