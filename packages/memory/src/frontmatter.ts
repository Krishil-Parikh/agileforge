// Vault note frontmatter (TA §13.3).
import YAML from "yaml";
import { z } from "zod";

export const PROVENANCE = [
  "sme_input",
  "ast_extracted",
  "debate_judge",
  "qa_verified",
  "external_web",
  "daemon",
  "agent_claim", // an agent proposal without code/test evidence: always reviewed
] as const;
export type Provenance = (typeof PROVENANCE)[number];

export const NoteMeta = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  status: z.enum(["active", "superseded", "quarantined"]).default("active"),
  valid_from: z.string().default(() => new Date().toISOString()),
  valid_to: z.string().nullable().default(null),
  superseded_by: z.string().nullable().default(null),
  provenance: z.enum(PROVENANCE).default("daemon"),
  links: z.array(z.string()).default([]),
  title: z.string().optional(),
  tags: z.array(z.string()).optional(),
  task: z.string().optional(),
});
export type NoteMeta = z.infer<typeof NoteMeta>;

export interface ParsedNote {
  meta: Record<string, unknown> | null;
  body: string;
}

export function parseNote(text: string): ParsedNote {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: null, body: text };
  try {
    const meta = YAML.parse(m[1]!) as unknown;
    return {
      meta: meta && typeof meta === "object" ? (meta as Record<string, unknown>) : null,
      body: text.slice(m[0].length),
    };
  } catch {
    return { meta: null, body: text };
  }
}

export function serializeNote(meta: Partial<NoteMeta> & { id: string; type: string }, body: string): string {
  const full = NoteMeta.parse(meta);
  return `---\n${YAML.stringify(full).trimEnd()}\n---\n\n${body.trim()}\n`;
}

/** `[[Target]]` / `[[target|alias]]` wiki links in a body (and the `links:` frontmatter list). */
export function wikiLinks(text: string): string[] {
  return [...text.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)].map((m) => m[1]!.trim());
}
