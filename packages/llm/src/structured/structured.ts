// zod schema → JSON output: instruct, parse, validate, one repair retry with the validation error (TA §7.2).
import type { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { repairJson } from "../tools/schema.ts";
import type { Message } from "../types.ts";

export const JSON_ONLY =
  "Respond only with a valid JSON object that matches the schema. Do not include any explanation, markdown or surrounding text.";

export function schemaInstruction(schema: z.ZodTypeAny): string {
  const js = zodToJsonSchema(schema, { $refStrategy: "none" }) as Record<string, unknown>;
  delete js.$schema;
  return `${JSON_ONLY}\n\nJSON Schema:\n${JSON.stringify(js)}`;
}

export function withSchema(messages: Message[], schema: z.ZodTypeAny): Message[] {
  return [{ role: "system", content: [{ type: "text", text: schemaInstruction(schema) }] }, ...messages];
}

export type ParseOutcome<T> = { ok: true; value: T } | { ok: false; error: string; raw: string };

export function parseStructured<S extends z.ZodTypeAny>(text: string, schema: S): ParseOutcome<z.infer<S>> {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const candidate = repairJson(cleaned);
  if (candidate === undefined) return { ok: false, error: "output is not JSON", raw: text };
  const r = schema.safeParse(candidate);
  if (r.success) return { ok: true, value: r.data };
  return {
    ok: false,
    error: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
    raw: text,
  };
}

export function repairMessage(prev: string, error: string): Message[] {
  return [
    { role: "assistant", content: [{ type: "text", text: prev }] },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `Your previous output was invalid: ${error}\nReturn the corrected JSON object only.`,
        },
      ],
    },
  ];
}
