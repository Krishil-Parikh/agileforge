// SME documents (TA §12.1/§12.4, plan P7-08): copy into .team-memory/sources/, convert to markdown so the vault
// indexer can chunk (~800 tokens) and FTS/embed them. PDF via unpdf, DOCX via mammoth, SQL DDL and OpenAPI get
// structured summaries, images become a stub note (an optional `cheap` LLM pass can describe them).
// Everything from a document enters as `sme_input`; facts copied from web pages enter quarantined elsewhere.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { serializeNote } from "@agileforge/memory";
import YAML from "yaml";

export const DOC_EXTENSIONS = new Set([
  ".pdf",
  ".md",
  ".markdown",
  ".docx",
  ".txt",
  ".sql",
  ".yaml",
  ".yml",
  ".json",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
]);

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "doc";

/** Optional semantic pass (llm profile `cheap`): returns a short description or summary. */
export type Describe = (input: {
  kind: "image" | "summary";
  name: string;
  text?: string;
  bytes?: Uint8Array;
}) => Promise<string | null>;

function sqlSummary(sql: string): string {
  const tables = [
    ...sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?([`"[]?[\w.]+[`"\]]?)\s*\(([\s\S]*?)\);/gi),
  ];
  if (!tables.length) return "";
  return [
    "## Tables",
    ...tables.map((m) => {
      const cols = m[2]!
        .split(/,(?![^(]*\))/)
        .map((c) => c.trim().split(/\s+/).slice(0, 2).join(" "))
        .filter((c) => c && !/^(primary|foreign|unique|constraint|check|key|index)\b/i.test(c));
      return `- **${m[1]!.replace(/[`"[\]]/g, "")}**: ${cols.join(", ")}`;
    }),
  ].join("\n");
}

function openApiSummary(doc: Record<string, unknown>): string | null {
  if (!doc.openapi && !doc.swagger) return null;
  const paths = (doc.paths ?? {}) as Record<string, Record<string, { summary?: string; operationId?: string }>>;
  const lines = ["## Endpoints"];
  for (const [p, ops] of Object.entries(paths))
    for (const [m, op] of Object.entries(ops))
      if (/^(get|post|put|patch|delete|head|options)$/i.test(m))
        lines.push(
          `- \`${m.toUpperCase()} ${p}\`${op.operationId ? ` (${op.operationId})` : ""}${op.summary ? ` — ${op.summary}` : ""}`,
        );
  const info = (doc.info ?? {}) as { title?: string; version?: string };
  return `OpenAPI ${String(doc.openapi ?? doc.swagger)} · ${info.title ?? ""} ${info.version ?? ""}\n\n${lines.join("\n")}`;
}

export async function toMarkdown(file: string, describe?: Describe): Promise<{ markdown: string; kind: string }> {
  const ext = extname(file).toLowerCase();
  const name = basename(file);
  if (ext === ".md" || ext === ".markdown" || ext === ".txt")
    return { markdown: readFileSync(file, "utf8"), kind: "text" };
  if (ext === ".pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(readFileSync(file)));
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = (Array.isArray(text) ? text : [text]).map((t, i) => `## Page ${i + 1}\n\n${t.trim()}`);
    return { markdown: pages.join("\n\n"), kind: "pdf" };
  }
  if (ext === ".docx") {
    const mammoth = (await import("mammoth")) as unknown as {
      extractRawText(o: { path: string }): Promise<{ value: string }>;
    };
    return { markdown: (await mammoth.extractRawText({ path: file })).value, kind: "docx" };
  }
  if (ext === ".sql") {
    const sql = readFileSync(file, "utf8");
    return { markdown: `${sqlSummary(sql)}\n\n## DDL\n\n\`\`\`sql\n${sql.slice(0, 20_000)}\n\`\`\``, kind: "sql" };
  }
  if (ext === ".yaml" || ext === ".yml" || ext === ".json") {
    const raw = readFileSync(file, "utf8");
    let parsed: unknown = null;
    try {
      parsed = ext === ".json" ? JSON.parse(raw) : YAML.parse(raw);
    } catch {}
    const api = parsed && typeof parsed === "object" ? openApiSummary(parsed as Record<string, unknown>) : null;
    return api
      ? { markdown: api, kind: "openapi" }
      : { markdown: `\`\`\`${ext.slice(1)}\n${raw.slice(0, 20_000)}\n\`\`\``, kind: "text" };
  }
  // Images: optional description through the cheap model; otherwise a stub that still makes the file findable.
  const d = describe
    ? await describe({ kind: "image", name, bytes: new Uint8Array(readFileSync(file)) }).catch(() => null)
    : null;
  return {
    markdown: d ?? `Image \`${name}\` (no description: no vision-capable cheap model configured).`,
    kind: "image",
  };
}

export interface IngestedDoc {
  source: string; // vault-relative path of the copied original
  note: string; // vault-relative path of the markdown note
  kind: string;
  chars: number;
}

export async function ingestDocument(repo: string, file: string, describe?: Describe): Promise<IngestedDoc> {
  const vault = join(repo, ".team-memory");
  const dir = join(vault, "sources");
  mkdirSync(join(dir, "originals"), { recursive: true });
  const name = basename(file);
  const ext = extname(name).toLowerCase();
  const id = `src-${slug(basename(name, ext))}`;
  const original = `sources/originals/${name}`;
  copyFileSync(file, join(vault, original));
  const { markdown, kind } = await toMarkdown(file, describe);
  const note = ext === ".md" || ext === ".markdown" ? `sources/${slug(basename(name, ext))}.md` : `sources/${id}.md`;
  const body = markdown.trim().startsWith("#") ? markdown : `# ${name}\n\n${markdown}`;
  writeFileSync(
    join(vault, note),
    serializeNote(
      { id, type: "source", provenance: "sme_input", title: name, tags: [kind] },
      `${body}\n\n_Original: \`${original}\`_`,
    ),
  );
  return { source: original, note, kind, chars: markdown.length };
}
