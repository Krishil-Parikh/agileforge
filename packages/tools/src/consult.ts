// ask_advisor and request_human (plan P11-06; TA §20.1, §21.4). Both speak only through ctx ports so `tools` stays
// free of llm/store (§6.3): the worker wires ask_advisor to agents' consultAdvisor (daemon-budgeted), request_human
// to a custom_guidance approval. Neither writes files; request_human blocks only this agent until the SME answers.
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { defineTool, type ToolResult } from "./types.ts";

const notWired = (what: string): ToolResult => ({ content: `${what} is not wired in this runtime`, isError: true });

export const askAdvisorTool = defineTool({
  name: "ask_advisor",
  description:
    "Consult the advisor (a stronger model; advice only, it cannot act) when you are stuck: the same error 2+ times, " +
    "an unclear design choice, a security or performance doubt. Attach the evidence: error text, failing test output, " +
    "the relevant files (by path) or diff. Asking again without NEW evidence is refused; the budget is per sprint.",
  args: z.object({
    topic: z.enum(["debugging", "architecture", "security", "performance"]).default("debugging"),
    question: z.string().min(10),
    errors: z.array(z.string()).default([]).describe("verbatim error / test output"),
    files: z.array(z.string()).default([]).describe("paths whose content the advisor should see"),
    notes: z.array(z.string()).default([]),
  }),
  mutates: false,
  async run(a, ctx) {
    if (!ctx.advisor) return notWired("the advisor");
    const evidence = [
      ...a.errors.map((t, i) => ({ kind: "error" as const, ref: `error-${i + 1}`, text: t })),
      ...a.files.flatMap((f) => {
        const p = isAbsolute(f) ? f : resolve(ctx.root, f);
        try {
          return [{ kind: "file" as const, ref: f, text: readFileSync(p, "utf8") }];
        } catch {
          return [];
        }
      }),
      ...a.notes.map((t, i) => ({ kind: "note" as const, ref: `note-${i + 1}`, text: t })),
    ];
    const r = await ctx.advisor.consult({ topic: a.topic, question: a.question, evidence });
    return r.ok
      ? { content: r.text, details: { advisorCallId: r.id } }
      : { content: `advisor refused: ${r.reason}`, isError: true };
  },
});

export const requestHumanTool = defineTool({
  name: "request_human",
  description:
    "Ask the SME (human) a question you cannot resolve from the spec, docs or code — e.g. an ambiguous requirement. " +
    "Only you wait for the answer; give options when there is a clear choice.",
  args: z.object({
    question: z.string().min(10),
    options: z.array(z.string()).max(6).default([]),
    why: z.string().default(""),
  }),
  mutates: false,
  async run(a, ctx) {
    if (!ctx.human) return notWired("the SME channel");
    const r = await ctx.human.ask({
      question: a.question,
      ...(a.options.length ? { options: a.options } : {}),
      ...(a.why ? { why: a.why } : {}),
    });
    if (r.status !== "approved")
      return { content: `the SME declined to answer (${r.status}); proceed with the spec as written`, isError: true };
    return { content: `SME answer: ${r.answer ?? "(approved without a note)"}` };
  },
});

export const consultTools = [askAdvisorTool, requestHumanTool];
