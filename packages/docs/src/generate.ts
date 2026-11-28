// Three-document generation (plan P8-13; TA §15.2): PRD → TECHNICAL_APPROACH → DESIGN, each written by a host
// provided model call that sees the previous documents so they stay consistent. Required-section validation with
// one retry per doc. The host (orchestrator) injects `render` (prompts/ceremonies) and `write` (model call) —
// `docs` may not import llm or agents (TA §6.3).
import { checkSections, type DocKind, reorderSections, unwrapDoc } from "./sections.ts";

export interface DocAuthor {
  write(prompt: string, purpose: string): Promise<string>;
  render(name: string, vars: Record<string, string>): string;
}

export interface DocsInput {
  projectName: string;
  problem: string;
  constraints: string;
  /** Kickoff decision lines (ADR one-liners: "<question> → <decision> (<confidence>)"). */
  decisions: string;
  /** Ingestion / memory summary shown to authors. */
  context: string;
}

export interface DocSet {
  prd: string;
  ta: string;
  design: string;
}

export interface GenerateOptions {
  /** Extra instructions appended to a retry prompt (e.g. failed mermaid blocks from P8-14). */
  retryNote?: (kind: DocKind, problems: string[]) => string;
  /** Called with each produced doc in order (PRD, TA, DESIGN) right after its validation passes. */
  onDoc?: (kind: DocKind, content: string) => void;
}

const PURPOSES: Record<DocKind, string> = { PRD: "doc-prd", TA: "doc-ta", DESIGN: "doc-design" };

/** One document: author call, required-section check, one retry that lists exactly what was missing. */
export async function generateDoc(
  kind: DocKind,
  author: DocAuthor,
  input: DocsInput,
  prior: { prd?: string; ta?: string },
  o: GenerateOptions = {},
): Promise<string> {
  const vars: Record<string, string> = {
    "project.name": input.projectName,
    problem: input.problem,
    constraints: input.constraints,
    decisions: input.decisions,
    context: input.context,
    ...(prior.prd ? { prd: prior.prd } : {}),
    ...(prior.ta ? { ta: prior.ta } : {}),
  };
  const base = author.render(PURPOSES[kind], vars);
  let doc = reorderSections(kind, unwrapDoc(await author.write(base, PURPOSES[kind])));
  let problems = checkSections(kind, doc);
  if (problems.length) {
    const note = o.retryNote ? `\n${o.retryNote(kind, problems)}` : "";
    const retry =
      `${base}\n\nYour previous answer failed validation:\n- ${problems.join("\n- ")}\n` +
      "Rewrite the complete document with every required section present and in order." +
      note;
    doc = reorderSections(kind, unwrapDoc(await author.write(retry, `${PURPOSES[kind]}:retry`)));
    problems = checkSections(kind, doc);
  }
  if (problems.length) throw new Error(`${kind} still invalid after retry: ${problems.join("; ")}`);
  o.onDoc?.(kind, doc);
  return doc;
}

export async function generateDocs(author: DocAuthor, input: DocsInput, o: GenerateOptions = {}): Promise<DocSet> {
  const prd = await generateDoc("PRD", author, input, {}, o);
  const ta = await generateDoc("TA", author, input, { prd }, o);
  const design = await generateDoc("DESIGN", author, input, { prd, ta }, o);
  return { prd, ta, design };
}
