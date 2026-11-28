// Live run: qwen2.5-coder:7b answered a tools request with the call as JSON text; the agent ended its turn.
import { expect, test } from "bun:test";
import { extractTextToolCalls, parseTextToolCalls, recoverTextToolCalls } from "../src/providers/text-tool-calls.ts";
import type { StreamEvent } from "../src/types.ts";

const offered = new Set(["skill_load", "write_file", "git_commit"]);
const model = { provider: "ollama", model: "qwen2.5-coder:7b" };

async function run(chunks: string[], tools = [...offered], extra: StreamEvent[] = []) {
  async function* src(): AsyncGenerator<StreamEvent> {
    for (const text of chunks) yield { type: "text_delta", text };
    yield* extra;
    yield { type: "done", stopReason: "end", model };
  }
  const out: StreamEvent[] = [];
  for await (const ev of recoverTextToolCalls(src(), tools)) out.push(ev);
  return out;
}

test("parse: bare, fenced, tagged and array forms; unknown tools and prose are refused", () => {
  const bare = '{"name": "skill_load", "arguments": {"name": "read_csv_file"}}';
  expect(parseTextToolCalls(bare, offered)).toEqual([{ name: "skill_load", args: { name: "read_csv_file" } }]);
  expect(parseTextToolCalls(`\`\`\`json\n${bare}\n\`\`\``, offered)?.length).toBe(1);
  expect(parseTextToolCalls(`<tool_call>\n${bare}\n</tool_call>`, offered)?.length).toBe(1);
  expect(
    parseTextToolCalls('[{"name":"write_file","arguments":"{\\"path\\":\\"a.py\\"}"},{"name":"git_commit"}]', offered),
  ).toEqual([
    { name: "write_file", args: { path: "a.py" } },
    { name: "git_commit", args: {} },
  ]);
  expect(parseTextToolCalls('{"name": "rm_rf", "arguments": {}}', offered)).toBeNull();
  expect(parseTextToolCalls(`Sure! ${bare}`, offered)).toBeNull();
  expect(parseTextToolCalls('{"done": [], "doing": []}', offered)).toBeNull();
  // Live run: a leaked chat-template token after the call, and two calls written back to back.
  expect(parseTextToolCalls(`${bare}\n<|im_start|>\n`, offered)?.length).toBe(1);
  expect(parseTextToolCalls(`${bare}\n{"name": "git_commit", "arguments": {"message": "m"}}`, offered)?.length).toBe(2);
  // Live run: commentary after the calls ("…}} Edit splitter.py to implement…") is kept as text; the calls run.
  expect(extractTextToolCalls(`${bare}\nand then I will commit`, offered)).toEqual({
    calls: [{ name: "skill_load", args: { name: "read_csv_file" } }],
    rest: "and then I will commit",
  });
  // Live run: the model invents the results of its own calls. Only the calls before the first invented result count.
  const session = [
    '{"name": "write_file", "arguments": {"path": "t.py", "content": "x"}}',
    '{"name": "git_commit"}',
    "```",
    "<tool_response>",
    "FAILED (errors=1)",
    "</tool_response>",
    '{"name": "write_file", "arguments": {"path": "fix.py", "content": "y"}}',
  ].join("\n");
  expect(parseTextToolCalls(session, offered)).toEqual([
    { name: "write_file", args: { path: "t.py", content: "x" } },
    { name: "git_commit", args: {} },
  ]);
});

test("stream: a JSON call becomes a real tool call; prose streams through untouched", async () => {
  const out = await run(['{"name": "skill_load", ', '"arguments": {"name": "read_csv_file"}}']);
  expect(out.map((e) => e.type)).toEqual(["tool_call_start", "tool_call_delta", "tool_call_end", "done"]);
  expect(out.at(-1)).toMatchObject({ stopReason: "tool_use" });
  expect(out.find((e) => e.type === "text_delta")).toBeUndefined();

  const prose = await run(["Here is ", "the plan."]);
  expect(
    prose
      .filter((e) => e.type === "text_delta")
      .map((e) => (e as { text: string }).text)
      .join(""),
  ).toBe("Here is the plan.");
  // Structured JSON answers (standups, judges) with no tools offered are never touched.
  const json = await run(['{"done": []}'], []);
  expect(json[0]).toEqual({ type: "text_delta", text: '{"done": []}' });
  // JSON-looking text that is not a call is released unchanged at the end.
  const notCall = await run(['{"layers": ["api"]}']);
  expect(notCall.map((e) => e.type)).toEqual(["text_delta", "done"]);
});

test("a real structured tool call wins: held text is released as text, nothing is invented", async () => {
  const out = await run(
    ['{"name": "skill_load", "arguments": {}}'],
    [...offered],
    [
      { type: "tool_call_start", id: "c1", name: "write_file" },
      { type: "tool_call_end", id: "c1", name: "write_file", args: { path: "x" } },
    ],
  );
  expect(out.filter((e) => e.type === "tool_call_end").length).toBe(1);
  expect(out.some((e) => e.type === "text_delta")).toBe(true);
});
