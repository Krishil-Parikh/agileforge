// Port of graphify/build.py + the cross-file resolution passes (extractors/resolution.py,
// symbol_resolution.py, markdown_resolution.py) at the fidelity AgileForge needs:
//   - merge per-file extractions (nodes dedup by id; later records only fill missing fields)
//   - imports → file-level `imports_from` edges (type-only / deferred flags kept for cycle detection)
//   - calls → `calls` edges: same-file or self-qualified EXTRACTED; unique corpus-wide name INFERRED; several
//     candidates resolved through an import INFERRED; otherwise unlinked (Graphify: "never guessed")
//   - inheritance → `extends` / `implements` (EXTRACTED in-file, INFERRED cross-file)
//   - doc links → `references`; inline-code mentions of a unique symbol → INFERRED `mentions`
//   - dangling edges dropped (validate.py)

import { type FileExtraction, resolveImport } from "./extract/engine.ts";
import type { DocExtraction } from "./extract/markdown.ts";
import { type GEdge, Graph } from "./graph.ts";
import { makeId } from "./ids.ts";

const NOISE_CALLS = new Set([
  "print",
  "len",
  "str",
  "int",
  "dict",
  "list",
  "set",
  "range",
  "isinstance",
  "super",
  "console",
  "log",
  "push",
  "map",
  "filter",
  "forEach",
  "then",
  "catch",
  "resolve",
  "reject",
  "toString",
  "join",
  "split",
  "slice",
  "replace",
  "get",
  "set",
  "has",
  "add",
  "require",
  "assert",
  "expect",
  "describe",
  "it",
  "test",
  "fmt",
  "Println",
  "Printf",
  "Error",
  "String",
  "Number",
  "Boolean",
  "Array",
  "Object",
  "JSON",
  "parse",
  "stringify",
  "Promise",
  "Map",
  "Set",
  "Date",
]);

export interface BuildInput {
  code: FileExtraction[];
  docs: DocExtraction[];
}

export function build(input: BuildInput): Graph {
  const G = new Graph();
  for (const x of [...input.code, ...input.docs]) for (const n of x.nodes) G.addNode(n);
  for (const x of [...input.code, ...input.docs]) for (const e of x.edges) G.addEdge(e);

  const files = new Set(input.code.map((c) => c.file));
  const fileIdOf = new Map(input.code.map((c) => [c.file, c.fileId]));
  // name → definitions (corpus-wide), and per file
  const byName = new Map<string, Array<{ id: string; file: string; kind: string; owner?: string }>>();
  for (const c of input.code)
    for (const d of c.defs)
      byName.set(d.name, [
        ...(byName.get(d.name) ?? []),
        { id: d.id, file: c.file, kind: d.kind, ...(d.owner ? { owner: d.owner } : {}) },
      ]);
  // imports
  const importsOf = new Map<string, Set<string>>();
  for (const c of input.code) {
    const set = new Set<string>();
    for (const im of c.pending.imports) {
      const target = resolveImport(c.file, im.spec, files);
      if (!target || target === c.file) continue;
      set.add(target);
      const e: GEdge = {
        source: c.fileId,
        target: fileIdOf.get(target)!,
        relation: im.reExport ? "re_exports" : "imports_from",
        confidence: "EXTRACTED",
        source_file: c.file,
        source_location: `L${im.line}`,
        weight: 1,
        ...(im.typeOnly ? { type_only: true } : {}),
        ...(im.deferred ? { deferred: true } : {}),
      };
      G.addEdge(e);
    }
    importsOf.set(c.file, set);
  }
  const ownerClass = (from: string): string | undefined => {
    // A method id is make_id(classId, name); walk the method edge back to its class.
    for (const e of G.edgesOf(from)) if (e.relation === "method" && e.target === from) return e.source;
    return undefined;
  };
  for (const c of input.code) {
    const imported = importsOf.get(c.file) ?? new Set();
    for (const call of c.pending.calls) {
      if (NOISE_CALLS.has(call.name) && call.receiver !== "self") continue;
      const cands = byName.get(call.name);
      if (!cands?.length) continue;
      let target: string | undefined;
      let confidence: GEdge["confidence"] = "EXTRACTED";
      if (call.receiver === "self") {
        const cls = ownerClass(call.from);
        target = cands.find((d) => d.owner === cls)?.id;
        if (!target) {
          const same = cands.filter((d) => d.file === c.file && d.kind === "method");
          if (same.length === 1) target = same[0]!.id;
        }
      } else {
        const same = cands.filter((d) => d.file === c.file && (call.receiver === "none" ? d.kind !== "method" : true));
        if (same.length === 1 && call.receiver === "none") target = same[0]!.id;
        else {
          const pool = call.receiver === "none" ? cands.filter((d) => d.kind !== "method") : cands;
          const viaImport = pool.filter((d) => imported.has(d.file));
          if (pool.length === 1) {
            target = pool[0]!.id;
            confidence = pool[0]!.file === c.file ? "EXTRACTED" : "INFERRED";
          } else if (viaImport.length === 1) {
            target = viaImport[0]!.id;
            confidence = "INFERRED";
          } else if (call.receiver === "other" && pool.length > 1 && pool.length <= 3 && viaImport.length === 0) {
            // A member call with a few equally plausible owners: record it once, as AMBIGUOUS (report reviews these).
            target = pool.sort((a, b) => (a.id < b.id ? -1 : 1))[0]!.id;
            confidence = "AMBIGUOUS";
          }
        }
      }
      if (!target || target === call.from) continue;
      G.addEdge({
        source: call.from,
        target,
        relation: "calls",
        confidence,
        source_file: c.file,
        source_location: `L${call.line}`,
        weight: 1,
      });
    }
    for (const b of c.pending.bases) {
      const cands = (byName.get(b.name) ?? []).filter(
        (d) => d.kind === "class" || d.kind === "interface" || d.kind === "type",
      );
      const local = cands.filter((d) => d.file === c.file);
      const pick =
        local.length === 1
          ? local[0]
          : cands.length === 1
            ? cands[0]
            : cands.filter((d) => imported.has(d.file)).length === 1
              ? cands.find((d) => imported.has(d.file))
              : undefined;
      if (!pick || pick.id === b.from) continue;
      G.addEdge({
        source: b.from,
        target: pick.id,
        relation: b.relation,
        confidence: pick.file === c.file ? "EXTRACTED" : "INFERRED",
        source_file: c.file,
        source_location: `L${b.line}`,
        weight: 1,
      });
    }
  }
  // documents
  const docByPath = new Map(input.docs.map((d) => [d.file, d.fileId]));
  const docByStem = new Map(
    input.docs.map((d) => [
      d.file
        .split("/")
        .pop()!
        .replace(/\.\w+$/, "")
        .toLowerCase(),
      d.fileId,
    ]),
  );
  for (const d of input.docs) {
    for (const l of d.links) {
      const target = l.target.startsWith("[[")
        ? docByStem.get(l.target.slice(2, -2).toLowerCase())
        : (docByPath.get(l.target) ?? fileIdOf.get(l.target));
      if (target && target !== l.from)
        G.addEdge({
          source: l.from,
          target,
          relation: "references",
          confidence: "EXTRACTED",
          source_file: d.file,
          source_location: `L${l.line}`,
          weight: 1,
        });
    }
    for (const m of d.mentions) {
      const cands = (byName.get(m.symbol) ?? []).filter((x) => x.kind !== "method" || m.symbol.length > 4);
      if (cands.length === 1)
        G.addEdge({
          source: m.from,
          target: cands[0]!.id,
          relation: "mentions",
          confidence: "INFERRED",
          confidence_score: 0.7,
          source_file: d.file,
          source_location: `L${m.line}`,
          weight: 0.5,
        });
    }
  }
  void makeId;
  return G;
}
