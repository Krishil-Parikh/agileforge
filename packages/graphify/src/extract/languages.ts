// Per-language tree-sitter specs (Graphify's extractors/*.py, reduced to the node types each one walks).
// Grammars come prebuilt from tree-sitter-wasms; one spec drives the shared engine (Graphify's engine.py).

export interface LangSpec {
  grammar: string;
  /** Comment line prefix(es) used for rationale comments (`# NOTE:` / `// WHY:` …). */
  comment: string[];
  classes: string[];
  functions: string[];
  /** Function-like nodes that are methods when nested in a class body. */
  methods: string[];
  interfaces?: string[];
  types?: string[];
  calls: string[];
  imports: string[];
  /** Python-style docstrings (first string statement of a body). */
  docstrings?: boolean;
  /** Variable declarators whose value is a function (JS/TS `const f = () => …`). */
  fnVars?: string[];
}

const JS: LangSpec = {
  grammar: "javascript",
  comment: ["//", "*", "/*"],
  classes: ["class_declaration", "class"],
  functions: ["function_declaration", "generator_function_declaration"],
  methods: ["method_definition"],
  calls: ["call_expression", "new_expression"],
  imports: ["import_statement", "export_statement"],
  fnVars: ["variable_declarator"],
};
const TS: LangSpec = {
  ...JS,
  grammar: "typescript",
  classes: ["class_declaration", "abstract_class_declaration", "class"],
  interfaces: ["interface_declaration"],
  types: ["type_alias_declaration", "enum_declaration"],
  methods: ["method_definition", "method_signature", "abstract_method_signature"],
};

export const LANGS: Record<string, LangSpec> = {
  ".js": JS,
  ".jsx": JS,
  ".mjs": JS,
  ".cjs": JS,
  ".ts": TS,
  ".mts": TS,
  ".cts": TS,
  ".tsx": { ...TS, grammar: "tsx" },
  ".py": {
    grammar: "python",
    comment: ["#"],
    classes: ["class_definition"],
    functions: ["function_definition"],
    methods: ["function_definition"],
    calls: ["call"],
    imports: ["import_statement", "import_from_statement"],
    docstrings: true,
  },
  ".go": {
    grammar: "go",
    comment: ["//"],
    classes: ["type_spec"],
    functions: ["function_declaration"],
    methods: ["method_declaration"],
    calls: ["call_expression"],
    imports: ["import_spec"],
  },
  ".rs": {
    grammar: "rust",
    comment: ["//"],
    classes: ["struct_item", "enum_item", "impl_item"],
    interfaces: ["trait_item"],
    functions: ["function_item"],
    methods: ["function_item"],
    calls: ["call_expression", "macro_invocation"],
    imports: ["use_declaration", "mod_item"],
  },
  ".java": {
    grammar: "java",
    comment: ["//", "*"],
    classes: ["class_declaration", "enum_declaration", "record_declaration"],
    interfaces: ["interface_declaration"],
    functions: [],
    methods: ["method_declaration", "constructor_declaration"],
    calls: ["method_invocation", "object_creation_expression"],
    imports: ["import_declaration"],
  },
  ".kt": {
    grammar: "kotlin",
    comment: ["//", "*"],
    classes: ["class_declaration", "object_declaration"],
    functions: ["function_declaration"],
    methods: ["function_declaration"],
    calls: ["call_expression"],
    imports: ["import_header"],
  },
  ".cs": {
    grammar: "c_sharp",
    comment: ["//", "*"],
    classes: ["class_declaration", "struct_declaration", "record_declaration", "enum_declaration"],
    interfaces: ["interface_declaration"],
    functions: ["local_function_statement"],
    methods: ["method_declaration", "constructor_declaration"],
    calls: ["invocation_expression", "object_creation_expression"],
    imports: ["using_directive"],
  },
  ".rb": {
    grammar: "ruby",
    comment: ["#"],
    classes: ["class", "module"],
    functions: ["method"],
    methods: ["method", "singleton_method"],
    calls: ["call"],
    imports: [],
  },
  ".php": {
    grammar: "php",
    comment: ["//", "#", "*"],
    classes: ["class_declaration", "trait_declaration"],
    interfaces: ["interface_declaration"],
    functions: ["function_definition"],
    methods: ["method_declaration"],
    calls: [
      "function_call_expression",
      "member_call_expression",
      "scoped_call_expression",
      "object_creation_expression",
    ],
    imports: ["namespace_use_declaration"],
  },
  ".c": {
    grammar: "c",
    comment: ["//", "*"],
    classes: ["struct_specifier"],
    functions: ["function_definition"],
    methods: [],
    calls: ["call_expression"],
    imports: ["preproc_include"],
  },
  ".h": {
    grammar: "c",
    comment: ["//", "*"],
    classes: ["struct_specifier"],
    functions: ["function_definition"],
    methods: [],
    calls: ["call_expression"],
    imports: ["preproc_include"],
  },
  ".cpp": {
    grammar: "cpp",
    comment: ["//", "*"],
    classes: ["class_specifier", "struct_specifier"],
    functions: ["function_definition"],
    methods: ["function_definition"],
    calls: ["call_expression"],
    imports: ["preproc_include"],
  },
  ".hpp": {
    grammar: "cpp",
    comment: ["//", "*"],
    classes: ["class_specifier", "struct_specifier"],
    functions: ["function_definition"],
    methods: ["function_definition"],
    calls: ["call_expression"],
    imports: ["preproc_include"],
  },
  ".swift": {
    grammar: "swift",
    comment: ["//"],
    classes: ["class_declaration", "protocol_declaration"],
    functions: ["function_declaration"],
    methods: ["function_declaration"],
    calls: ["call_expression"],
    imports: ["import_declaration"],
  },
  ".scala": {
    grammar: "scala",
    comment: ["//", "*"],
    classes: ["class_definition", "object_definition", "trait_definition"],
    functions: ["function_definition"],
    methods: ["function_definition"],
    calls: ["call_expression"],
    imports: ["import_declaration"],
  },
};
LANGS[".cc"] = LANGS[".cpp"]!;
LANGS[".cxx"] = LANGS[".cpp"]!;

export const CODE_EXTENSIONS = new Set(Object.keys(LANGS));
export const DOC_EXTENSIONS = new Set([".md", ".markdown", ".mdx", ".txt", ".rst"]);
export const PAPER_EXTENSIONS = new Set([".pdf"]);
export const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);

export function fileCategory(path: string): "code" | "document" | "paper" | "image" | "other" {
  const i = path.lastIndexOf(".");
  const ext = i >= 0 ? path.slice(i).toLowerCase() : "";
  if (CODE_EXTENSIONS.has(ext)) return "code";
  if (DOC_EXTENSIONS.has(ext)) return "document";
  if (PAPER_EXTENSIONS.has(ext)) return "paper";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  return "other";
}

/** Graphify `_LANG_FAMILY` (used to suppress cross-language INFERRED surprises). */
export function langFamily(path: string): string {
  const i = path.lastIndexOf(".");
  const ext = i >= 0 ? path.slice(i).toLowerCase() : "";
  if ([".py"].includes(ext)) return "python";
  if ([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".vue", ".svelte"].includes(ext)) return "js";
  if ([".java", ".kt", ".kts", ".scala"].includes(ext)) return "jvm";
  if ([".c", ".h", ".cpp", ".cc", ".cxx", ".hpp"].includes(ext)) return "c";
  if ([".cs", ".vb"].includes(ext)) return "dotnet";
  return ext.slice(1);
}
