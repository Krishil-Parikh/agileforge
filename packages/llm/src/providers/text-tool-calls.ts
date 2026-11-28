// Tool calls written as text. Some local models served through Ollama's OpenAI-compatible endpoint answer a tools
// request with the call as plain JSON in the message content instead of a structured tool_calls entry (live run,
// qwen2.5-coder:7b: `{"name": "skill_load", "arguments": {"name": "read_csv_file"}}`). The agent loop saw a final
// text answer, ended the turn, and the task was blocked with "You did not commit anything".
// None of the vendored harnesses (pi, opencode, oh-my-pi) handle this: they rely on the provider, so this is ours.
// Strict on purpose: only a reply whose whole text is one or more calls to tools that were actually offered.
import type { StreamEvent } from "../types.ts";

interface TextCall {
  name: string;
  args: Record<string, unknown>;
}

const LOOKS_LIKE_CALL = /^\s*(\{|\[|```|<tool_call>)/;

/** Parse `{"name","arguments"}` objects (bare, in a ``` fence, in <tool_call> tags, or as an array); else null. */
export function parseTextToolCalls(text: string, offered: ReadonlySet<string>): TextCall[] | null {
  return extractTextToolCalls(text, offered)?.calls ?? null;
}

/**
 * The calls at the start of a reply, and the commentary after them (live run: `{"name": "edit", ...}} Edit
 * splitter.py to implement...`). Calls must come first: prose before a call means it is not one.
 */
export function extractTextToolCalls(
  text: string,
  offered: ReadonlySet<string>,
): { calls: TextCall[]; rest: string } | null {
  // The model's turn ends at the first result it invents or the first template token it leaks (live run: three calls,
  // then a made-up `<tool_response>` with a failing test, a "fix", a made-up pass and a git_commit with a fake sha).
  // Only the calls before that are real requests; the tools then return real results.
  let body = text.split(/<tool_response>|<\|im_start\|>|<\|im_end\|>|<\|endoftext\|>|<\|eot_id\|>/i)[0]!;
  // A stray ``` line the model put around its calls (not a full fence: those are handled below).
  if (!/^\s*```/.test(body)) body = body.replace(/^\s*```\s*$/gm, "");
  body = body.trim();
  const tagged = [...body.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)].map((m) => m[1]!);
  const chunks: string[] = [];
  if (tagged.length) {
    if (body.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "").trim()) return null;
    chunks.push(...tagged);
  } else {
    const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(body);
    if (fenced) body = fenced[1]!.trim();
    chunks.push(body);
  }
  const out: TextCall[] = [];
  let rest = "";
  for (const c of chunks) {
    const parsed = jsonValues(c);
    if (!parsed) return null;
    const values = parsed.values;
    if (parsed.rest) {
      if (tagged.length) return null;
      rest = parsed.rest;
    }
    for (const item of values.flatMap((v) => (Array.isArray(v) ? v : [v]))) {
      if (!item || typeof item !== "object") return null;
      const o = item as { name?: unknown; arguments?: unknown; parameters?: unknown };
      const args = o.arguments ?? o.parameters ?? {};
      const parsed = typeof args === "string" ? safeObject(args) : args;
      if (typeof o.name !== "string" || !offered.has(o.name) || !parsed || typeof parsed !== "object") return null;
      out.push({ name: o.name, args: parsed as Record<string, unknown> });
    }
  }
  return out.length ? { calls: out, rest } : null;
}

/** JSON values written back to back at the start of `s`, and any text after them; null if `s` starts otherwise. */
function jsonValues(s: string): { values: unknown[]; rest: string } | null {
  const out: unknown[] = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (i >= s.length) break;
    const open = s[i];
    if (open !== "{" && open !== "[") {
      if (!out.length) return null;
      return { values: out, rest: s.slice(i).trim() };
    }
    let depth = 0;
    let inStr = false;
    let j = i;
    for (; j < s.length; j++) {
      const ch = s[j]!;
      if (inStr) {
        if (ch === "\\") j++;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) return null;
    try {
      out.push(JSON.parse(s.slice(i, j + 1)));
    } catch {
      return null;
    }
    i = j + 1;
  }
  return out.length ? { values: out, rest: "" } : null;
}

function safeObject(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/**
 * Hold back text that starts like a call while tools are offered; at the end, emit tool calls if the whole text is
 * one, otherwise release the text unchanged. Text that starts like prose streams through immediately.
 */
export async function* recoverTextToolCalls(
  events: AsyncIterable<StreamEvent>,
  offered: readonly string[],
): AsyncGenerator<StreamEvent> {
  if (!offered.length) {
    yield* events;
    return;
  }
  const names = new Set(offered);
  let held = "";
  let mode: "undecided" | "holding" | "streaming" = "undecided";
  let sawRealCall = false;
  let n = 0;
  for await (const ev of events) {
    if (ev.type === "tool_call_start" || ev.type === "tool_call_end") sawRealCall = true;
    if (ev.type === "text_delta" && mode !== "streaming") {
      held += ev.text;
      if (mode === "undecided" && held.trim()) mode = LOOKS_LIKE_CALL.test(held) ? "holding" : "streaming";
      if (mode === "streaming") {
        yield { type: "text_delta", text: held };
        held = "";
      }
      continue;
    }
    if (ev.type === "done" && held) {
      const found = sawRealCall ? null : extractTextToolCalls(held, names);
      if (found) {
        if (found.rest) yield { type: "text_delta", text: found.rest };
        for (const c of found.calls) {
          const id = `text_call_${++n}`;
          yield { type: "tool_call_start", id, name: c.name };
          yield { type: "tool_call_delta", id, argsJsonDelta: JSON.stringify(c.args) };
          yield { type: "tool_call_end", id, name: c.name, args: c.args, providerMeta: { recoveredFromText: true } };
        }
        yield { ...ev, stopReason: "tool_use" };
        continue;
      }
      yield { type: "text_delta", text: held };
      held = "";
    }
    if (ev.type === "error" && held) {
      yield { type: "text_delta", text: held };
      held = "";
    }
    yield ev;
  }
}
