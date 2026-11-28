// Mermaid extraction + degraded structural validation + author retry loop (P8-14).
import { expect, test } from "bun:test";
import { checkMermaid, extractMermaid, fixMermaid, resolveValidator, structuralCheck } from "../src/index.ts";

const md = [
  "text",
  "```mermaid",
  "flowchart LR",
  "A-->B",
  "B-->C",
  "```",
  "more",
  "```mermaid",
  "sequenceDiagram",
  "participant A",
  "A->>B: hi",
  "```",
].join("\n");

test("extractMermaid finds blocks in order with types and offsets", () => {
  const blocks = extractMermaid(md);
  expect(blocks.map((b) => [b.i, b.type])).toEqual([
    [0, "flowchart"],
    [1, "sequenceDiagram"],
  ]);
  expect(md.slice(blocks[0]!.start, blocks[0]!.end)).toContain("A-->B");
  expect(extractMermaid("no diagrams")).toEqual([]);
});

test("structuralCheck accepts valid families and catches common model mistakes", () => {
  expect(structuralCheck("flowchart LR\nA-->B")).toBeNull();
  expect(structuralCheck("graph TD\nsubgraph s\nA-->B\nend")).toBeNull();
  expect(structuralCheck("sequenceDiagram\nparticipant A\nA->>B: x")).toBeNull();
  expect(structuralCheck('erDiagram\nORDERS ||--o{ ITEMS : has\nORDERS {\nstring id "pk"\n}')).toBeNull();
  expect(structuralCheck("```mermaid")).toContain("unknown diagram type");
  expect(structuralCheck("flowchart LR")).toBe("flowchart without any edges or subgraphs");
  expect(structuralCheck("flowchart LR\n-->B")).toBe("edge without a left side: -->B");
  expect(structuralCheck("flowchart LR\nA-->B[")).toBe("unclosed bracket");
  expect(structuralCheck("flowchart LR\nA[label")).toBe("unclosed bracket");
  expect(structuralCheck('flowchart LR\nA["oops -->B')).toBe("unterminated quoted string");
  expect(structuralCheck("erDiagram\nORDERS {\nstring id\n}")).toBe("erDiagram without relationships");
  expect(structuralCheck("sequenceDiagram\nA->>B: hi")).toBe("sequenceDiagram without participants");
  expect(structuralCheck("%% only a comment\nflowchart LR\nA-->B")).toBeNull();
});

test("resolveValidator never throws and names the applied standard", async () => {
  const v = await resolveValidator();
  expect(["mmdc", "mermaid", "structural"]).toContain(v.name);
  expect(await v.validate("flowchart LR\nA-->B")).toBeNull();
  expect(await v.validate("not a diagram at all")).not.toBeNull();
  const forced = await resolveValidator({ forceStructural: true });
  expect(forced.name).toBe("structural");
}, 30_000);

test("checkMermaid reports one problem per broken block, keeping the error and source", async () => {
  const v = await resolveValidator({ forceStructural: true });
  const bad = "```mermaid\nflowchart LR\n```";
  const problems = await checkMermaid(`${md}\n${bad}`, v);
  expect(problems).toHaveLength(1);
  expect(problems[0]!.i).toBe(2);
  expect(problems[0]!.error).toContain("without any edges");
});

test("fixMermaid splices author corrections back in and stops after 2 retries with the remaining problem", async () => {
  const v = await resolveValidator({ forceStructural: true });
  const broken = "# doc\n```mermaid\nflowchart LR\n```";
  let n = 0;
  const author = {
    write: async () => {
      n++;
      return n === 1 ? "```mermaid\nflowchart LR\nFix-->ed\n```" : "flowchart LR\nSecond-->try";
    },
    render: (_name: string, vars: Record<string, string>) => `fix::${vars.error}`,
  };
  const r = await fixMermaid(broken, "TECHNICAL_APPROACH.md", author, { validator: v });
  expect(r.fixed).toBe(1);
  expect(r.md).toContain("Fix-->ed");
  expect(r.md).not.toContain("```mermaid\nflowchart LR\n```");
  expect(r.retries).toBe(1);
  expect(r.remaining).toEqual([]);

  n = 0;
  const stubborn = {
    write: async () => `flowchart LR-${n++}`,
    render: (_n2: string, _v: Record<string, string>) => "x",
  };
  const r2 = await fixMermaid(broken, "TA", stubborn, { validator: v });
  expect(r2.retries).toBe(2);
  expect(r2.remaining.length).toBeGreaterThan(0);
  // A repair that still fails never replaces the block (a chatty reply once made a diagram worse).
  expect(r2.md).toBe(broken);
  expect(r2.fixed).toBe(0);
});

test("fixMermaid drops empty author answers instead of wiping the block", async () => {
  const v = await resolveValidator({ forceStructural: true });
  const broken = "```mermaid\nflowchart LR\n```";
  const r = await fixMermaid(
    broken,
    "TA",
    { write: async () => "   ", render: () => "x" },
    { validator: v, maxRetries: 1 },
  );
  expect(r.md).toBe(broken);
  expect(r.remaining).toHaveLength(1);
});
