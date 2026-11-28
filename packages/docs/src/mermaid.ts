// Mermaid validation + author retry loop (plan P8-14; TA §15.2 "A document with a broken diagram never reaches
// you"). Validation tries, in order: the `mmdc` CLI if installed, the npm `mermaid` parser if importable, then a
// DEGRADED structural check (this repo's fail-soft policy for optional deps: the machine may have neither). The
// degraded mode is reported by validator name so phase reports and the TUI can say which standard was applied.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface MermaidBlock {
  i: number;
  type: string;
  code: string;
  start: number;
  end: number;
}

export interface MermaidValidator {
  name: "mmdc" | "mermaid" | "structural";
  validate(code: string): Promise<string | null>;
}

const DIAGRAM_TYPES = [
  "flowchart",
  "graph",
  "sequenceDiagram",
  "erDiagram",
  "stateDiagram",
  "classDiagram",
  "gantt",
  "journey",
  "pie",
  "quadrantChart",
  "requirementDiagram",
  "gitGraph",
  "mindmap",
  "timeline",
];

/** All ```mermaid fences with offsets and the first-line diagram type ("" when the block is empty). */
export function extractMermaid(md: string): MermaidBlock[] {
  const out: MermaidBlock[] = [];
  const re = /```mermaid\s*\n([\s\S]*?)```/g;
  let i = 0;
  for (const m of md.matchAll(re)) {
    const code = m[1]!.replace(/\s+$/, "");
    const first = code.split("\n").find((l) => l.trim()) ?? "";
    const type = DIAGRAM_TYPES.find((t) => first.trim().toLowerCase().startsWith(t.toLowerCase())) ?? "";
    out.push({ i: i++, type, code, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

function balanced(code: string): string | null {
  const closers: Record<string, string> = { "]": "[", ")": "(", "}": "{" };
  const stack: string[] = [];
  let inStr = false;
  for (const ch of code) {
    if (inStr) {
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if ("[({".includes(ch)) stack.push(ch);
    else if ("])}".includes(ch)) {
      if (stack.pop() !== closers[ch]) return `unbalanced ${ch}`;
    }
  }
  if (inStr) return "unterminated quoted string";
  if (stack.length) return "unclosed bracket";
  return null;
}

/** Structural rules per diagram family — degraded mode; strict checks only for unambiguous syntax. */
export function structuralCheck(code: string): string | null {
  const lines = code
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("%%"));
  if (!lines.length) return "empty diagram";
  const head = lines[0]!;
  const type = DIAGRAM_TYPES.find((t) => head.toLowerCase().startsWith(t.toLowerCase()));
  if (!type) return `unknown diagram type: "${head.split(/\s+/)[0]}"`;
  const body = lines.slice(1);
  const erRel = /^\s*[A-Za-z_][\w-]*\s+[|}{o.]+-{2,3}[|}{o.]+\s+[A-Za-z_][\w-]*\s*:/;
  const balanceSource = type === "erDiagram" ? body.filter((l) => !erRel.test(l)).join("\n") : code;
  const br = balanced(balanceSource);
  if (br) return br;
  const ARROW = /-\.->|-\.-|-->|---|==>/;
  if (type === "flowchart" || type === "graph") {
    if (!body.some((l) => ARROW.test(l) || /^(subgraph|end)\b/.test(l)))
      return "flowchart without any edges or subgraphs";
    for (const l of body) {
      if (/\bclassDef\b|\bclass\b|\bsubgraph\b|\bend\b/.test(l)) continue;
      const arrow = l.match(ARROW);
      if (!arrow) continue;
      if (!l.slice(0, arrow.index).trim()) return `edge without a left side: ${l.slice(0, 40)}`;
    }
  }
  if (type === "erDiagram") {
    if (!body.some((l) => erRel.test(l))) return "erDiagram without relationships";
  }
  if (type === "sequenceDiagram") {
    if (!body.some((l) => /^(participant|actor)\b/.test(l))) return "sequenceDiagram without participants";
    if (!body.some((l) => /->+|-->>?|-\.->/.test(l))) return "sequenceDiagram without messages";
  }
  return null;
}

async function mmdcValidator(path: string): Promise<MermaidValidator["validate"]> {
  return async (code) => {
    const dir = mkdtempSync(join(tmpdir(), "af-mmdc-"));
    const src = join(dir, "d.mmd");
    const dst = join(dir, "d.svg");
    writeFileSync(src, code, "utf8");
    const proc = Bun.spawn([path, "-i", src, "-o", dst], { stdout: "pipe", stderr: "pipe", windowsHide: true });
    const stderr = await new Response(proc.stderr).text();
    const code0 = await proc.exited;
    if (code0 === 0) return null;
    return (
      stderr.split("\n").find((l) => l.trim() && !/PUPPETEER|Generated with|INFO/.test(l)) ?? `mmdc exit ${code0}`
    ).trim();
  };
}

async function npmMermaidValidator(): Promise<MermaidValidator["validate"] | null> {
  // Resolve locally first: a bare dynamic import of a missing package can trigger Bun's network
  // auto-install, which stalls CI and smuggles an un-pinned dependency into the probe.
  try {
    Bun.resolveSync("mermaid/package.json", import.meta.dir);
  } catch {
    return null;
  }
  try {
    const mermaid = (await import("mermaid" as string)).default;
    if (!mermaid?.parse) return null;
    mermaid.initialize?.({ startOnLoad: false });
    return async (code) => {
      try {
        await mermaid.parse(code);
        return null;
      } catch (e) {
        return String(e instanceof Error ? e.message : e)
          .split("\n")
          .slice(0, 3)
          .join(" ");
      }
    };
  } catch {
    return null;
  }
}

/** Probe order: mmdc → mermaid npm → structural. Never throws; the name records the applied standard. */
export async function resolveValidator(o: { forceStructural?: boolean } = {}): Promise<MermaidValidator> {
  if (!o.forceStructural) {
    const mmdc = Bun.which("mmdc");
    if (mmdc) return { name: "mmdc", validate: await mmdcValidator(mmdc) };
    const npm = await npmMermaidValidator();
    if (npm) return { name: "mermaid", validate: npm };
  }
  return { name: "structural", validate: async (code) => structuralCheck(code) };
}

export interface MermaidProblem {
  i: number;
  error: string;
  code: string;
}

export async function checkMermaid(md: string, validator: MermaidValidator): Promise<MermaidProblem[]> {
  const out: MermaidProblem[] = [];
  for (const b of extractMermaid(md)) {
    const err = await validator.validate(b.code);
    if (err) out.push({ i: b.i, error: err, code: b.code });
  }
  return out;
}

export interface MermaidFixAuthor {
  write(prompt: string, purpose: string): Promise<string>;
  render(name: string, vars: Record<string, string>): string;
}

export interface MermaidFixResult {
  md: string;
  fixed: number;
  remaining: MermaidProblem[];
  retries: number;
}

/** Send broken blocks back to the author with the parser error, ≤2 retries, splicing replacements into the doc. */
const DIAGRAM_START =
  /^\s*(flowchart|graph|sequenceDiagram|erDiagram|classDiagram|stateDiagram(-v2)?|gantt|pie|journey|mindmap|timeline|gitGraph|quadrantChart|requirementDiagram|C4\w*)\b/;

/** The diagram in a model's reply: the first fenced block if there is one, from the first diagram keyword on. */
export function diagramFrom(reply: string): string {
  const fenced = /```(?:mermaid)?[ \t]*\n([\s\S]*?)\n?```/i.exec(reply);
  let body = (fenced ? fenced[1]! : reply).trim();
  const lines = body.split("\n");
  const start = lines.findIndex((l) => DIAGRAM_START.test(l));
  if (start > 0) body = lines.slice(start).join("\n").trim();
  // A nested fence inside the block (```mermaid ... ```mermaid ...): keep the innermost diagram.
  if (/```/.test(body)) {
    const inner = body.replace(/^[\s\S]*?```(?:mermaid)?[ \t]*\n/i, "");
    if (inner !== body) return diagramFrom(inner);
    return body
      .split("\n")
      .filter((l) => !/^\s*```/.test(l))
      .join("\n")
      .trim();
  }
  return body;
}

export async function fixMermaid(
  md: string,
  docName: string,
  author: MermaidFixAuthor,
  o: { maxRetries?: number; validator?: MermaidValidator } = {},
): Promise<MermaidFixResult> {
  const validator = o.validator ?? (await resolveValidator());
  const maxRetries = o.maxRetries ?? 2;
  let working = md;
  let fixed = 0;
  let retries = 0;
  let problems = await checkMermaid(working, validator);
  while (problems.length && retries < maxRetries) {
    retries++;
    for (const prob of problems) {
      const prompt = author.render("doc-mermaid-fix", { doc: docName, error: prob.error, diagram: prob.code });
      const answer = diagramFrom(await author.write(prompt, `doc-mermaid-fix:${docName}`));
      if (!answer) continue;
      // Only a repair that validates replaces the block: a reply with chatter around a nested fence once made
      // the diagram worse ("Flowchart:" + a second ```mermaid + a "(Note: ...)" paragraph).
      if ((await checkMermaid(`\`\`\`mermaid\n${answer}\n\`\`\``, validator)).length) continue;
      const blocks = extractMermaid(working);
      const block = blocks.find((b) => b.i === prob.i);
      if (!block) continue;
      working = working.slice(0, block.start) + "```mermaid\n" + answer + "\n```" + working.slice(block.end);
      fixed++;
    }
    problems = await checkMermaid(working, validator);
  }
  return { md: working, fixed, remaining: problems, retries };
}
