// ToolSpec (zod) → JSON Schema for providers, plus tool-call argument repair.
import { zodToJsonSchema } from "zod-to-json-schema";
import type { ToolSpec, WireTool } from "../types.ts";

export function toWireTool(spec: ToolSpec): WireTool {
  const schema = zodToJsonSchema(spec.args, { target: "openApi3", $refStrategy: "none" }) as Record<string, unknown>;
  delete schema.$schema;
  if (schema.type !== "object") {
    return {
      name: spec.name,
      description: spec.description,
      parameters: { type: "object", properties: { value: schema }, required: ["value"] },
    };
  }
  return { name: spec.name, description: spec.description, parameters: schema };
}

export const toWireTools = (specs: ToolSpec[] = []): WireTool[] => specs.map(toWireTool);

/**
 * Best-effort repair of model-produced tool arguments: strips code fences, trailing commas,
 * single quotes around keys, and truncation at the end. Returns undefined when hopeless.
 */
export function repairJson(text: string): unknown {
  const attempts: string[] = [];
  let t = text.trim();
  attempts.push(t);
  t = t.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  attempts.push(t);
  const first = t.search(/[{[]/);
  if (first > 0) t = t.slice(first);
  t = t.replace(/,\s*([}\]])/g, "$1");
  attempts.push(t);
  attempts.push(t.replace(/([{,]\s*)'([^']+)'\s*:/g, '$1"$2":').replace(/:\s*'([^']*)'/g, ': "$1"'));
  attempts.push(closeBrackets(t));
  for (const a of attempts) {
    try {
      return JSON.parse(a);
    } catch {}
  }
  return undefined;
}

function closeBrackets(s: string): string {
  const stack: string[] = [];
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") stack.push("}");
    else if (c === "[") stack.push("]");
    else if (c === "}" || c === "]") stack.pop();
  }
  return (inStr ? `${s}"` : s) + stack.reverse().join("");
}
