import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventInput } from "@agileforge/events";
import {
  createKeyStore,
  createLLM,
  FakeProvider,
  fake,
  loadLLMConfig,
  ModelCatalog,
  ProviderRegistry,
} from "@agileforge/llm";
import { NoneSandbox } from "@agileforge/sandbox";
import { builtinTools } from "@agileforge/tools";
import {
  AgentLoop,
  allowList,
  Ledger,
  MessageQueue,
  MiddlewareChain,
  patchToolCalls,
  Session,
  userText,
} from "../src/index.ts";

function setup(turns: Parameters<FakeProvider["script"]>[0]) {
  const dir = mkdtempSync(join(tmpdir(), "af-harness-"));
  const root = join(dir, "wt");
  const fakeP = new FakeProvider({ turns });
  const base = loadLLMConfig({ home: "/nonexistent" });
  const llm = createLLM({
    registry: new ProviderRegistry().register(fakeP),
    keys: createKeyStore({ env: {}, path: "/nonexistent" }),
    catalog: new ModelCatalog(),
    config: {
      ...base,
      profiles: { ...base.profiles, dev: { primary: { provider: "fake", model: "fake-model" }, fallbacks: [] } },
    },
  });
  const session = Session.open(join(dir, "session.jsonl"), "dev-01");
  const ledger = new Ledger(join(dir, "ledger.jsonl"));
  const events: EventInput[] = [];
  const tools = builtinTools().pick(["read", "write", "edit", "shell"]);
  const queue = new MessageQueue();
  const loop = (hooks = {}, extra: Partial<ConstructorParameters<typeof AgentLoop>[0]> = {}) =>
    new AgentLoop({
      llm,
      session,
      ledger,
      tools,
      hooks,
      queue,
      chain: new MiddlewareChain().use(patchToolCalls),
      sink: (e) => events.push(e),
      toolContext: {
        root,
        sandbox: new NoneSandbox({ writable: [root], denyRead: [], network: "none" }),
        agentId: "dev-01",
        spillDir: join(dir, "spill"),
      },
      profile: "dev",
      attribution: { projectId: "p", agentId: "dev-01", taskId: "T-1" },
      ...extra,
    });
  return { dir, root, fakeP, session, ledger, events, queue, loop };
}

test("loop: tool call → ledger IN_FLIGHT→COMPLETED → file.changed → final answer", async () => {
  const s = setup([
    fake.toolCall("write", { path: "hello.txt", content: "hi\n" }, "c1"),
    fake.text("Done: created hello.txt"),
  ]);
  const r = await s.loop().run([userText("create hello.txt")]);
  expect(r).toMatchObject({ stopReason: "done", turns: 2, finalText: "Done: created hello.txt" });
  expect(readFileSync(join(s.root, "hello.txt"), "utf8")).toBe("hi\n");
  const states = readFileSync(s.ledger.file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).state);
  expect(states).toEqual(["IN_FLIGHT", "COMPLETED"]);
  expect(s.events.map((e) => e.type)).toEqual(
    expect.arrayContaining(["tool.started", "file.changed", "tool.completed"]),
  );
  // The second request saw the tool result.
  const second = s.fakeP.requests[1]!.messages;
  expect(second.some((m) => m.role === "tool")).toBe(true);
  expect(s.session.messages().map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
});

test("loop: hooks deny a tool; the model is told and the ledger records DENIED", async () => {
  const s = setup([fake.toolCall("shell", { command: "rm -rf /" }, "c1"), fake.text("ok, I won't")]);
  const r = await s.loop({ beforeTool: [allowList(new Set(["read", "write"]))] }).run([userText("go")]);
  expect(r.stopReason).toBe("done");
  expect(s.ledger.get("c1")?.state).toBe("DENIED");
  const toolMsg = s.session.messages().find((m) => m.role === "tool")!;
  expect(JSON.stringify(toolMsg)).toContain("denied");
});

test("loop: follow-ups continue the run; max turns stops runaway loops", async () => {
  const s = setup([fake.text("first"), fake.text("second")]);
  s.queue.followUp(userText("and also this"));
  const r = await s.loop().run([userText("start")]);
  expect(r.finalText).toBe("second");
  const s2 = setup([fake.toolCall("read", { path: "missing" }, "x")]);
  const fp = s2.fakeP;
  fp.script(Array.from({ length: 10 }, (_, i) => fake.toolCall("read", { path: "missing" }, `x${i}`)));
  const r2 = await s2.loop({}, { maxTurns: 3 }).run([userText("loop")]);
  expect(r2.stopReason).toBe("max_turns");
});

test("session tree: setLeaf rewinds without deleting; reopen restores the leaf", () => {
  const dir = mkdtempSync(join(tmpdir(), "af-session-"));
  const f = join(dir, "s.jsonl");
  const s = Session.open(f, "a");
  const e1 = s.addMessage(userText("one"));
  s.addMessage(userText("two"));
  s.setLeaf(e1.id);
  s.addMessage(userText("branch"));
  const re = Session.open(f, "a");
  expect(re.messages().map((m) => (m.content[0] as { text: string }).text)).toEqual(["one", "branch"]);
  expect(re.size).toBe(3);
});

test("ledger reconcile turns IN_FLIGHT into OUTCOME_UNKNOWN after a crash", () => {
  const dir = mkdtempSync(join(tmpdir(), "af-ledger-"));
  const l = new Ledger(join(dir, "l.jsonl"));
  l.inFlight("c1", "shell", { command: "npm install" });
  const reopened = new Ledger(join(dir, "l.jsonl"));
  expect(reopened.reconcile().map((r) => r.state)).toEqual(["OUTCOME_UNKNOWN"]);
});

test("patch-tool-calls adds results for dangling calls", async () => {
  const r = await patchToolCalls.beforeModel!({
    stable: [],
    volatile: [],
    turn: 0,
    agentId: "a",
    mode: "development",
    messages: [
      userText("x"),
      { role: "assistant", content: [{ type: "tool_call", id: "c9", name: "shell", args: {} }] },
    ],
  });
  expect(r.messages.at(-1)?.role).toBe("tool");
});

test("a fresh task branch hides earlier tasks' turns from the model", () => {
  const dir = mkdtempSync(join(tmpdir(), "af-branch-"));
  const s = Session.open(join(dir, "s.jsonl"), "a");
  s.addMessage(userText("task 1"));
  s.addMessage({ role: "assistant", content: [{ type: "text", text: "committed abc (task 1 report)" }] });
  s.setLeaf(null);
  s.addMarker("task_start", { taskId: "T-2" });
  s.addMessage(userText("task 2"));
  expect(s.messages().map((m) => (m.content[0] as { text: string }).text)).toEqual(["task 2"]);
  expect(s.size).toBe(4);
});

test("the loop reports a repeated call to the supervisor (supervisor.alert, detector loop)", async () => {
  const same = () => fake.toolCall("read", { path: "missing.ts" }, `r${Math.random()}`);
  const { loop, events } = setup([same(), same(), same(), fake.text("giving up")]);
  await loop().run([userText("go")]);
  const alert = events.find((e) => e.type === "supervisor.alert");
  expect(alert?.payload).toMatchObject({ detector: "loop", severity: "warn" });
  expect((alert!.payload as { message: string }).message).toContain("read called 3×");
});

test("steering sent mid-run and follow-ups are stored in the session as user messages (P12-06)", async () => {
  const s = setup([fake.toolCall("read", { path: "a.txt" }, "r1"), fake.text("ack steer"), fake.text("ack follow-up")]);
  // steer before the first tool result is consumed; follow-up runs after the main input settles
  s.queue.steer(userText("[from SME] use the v2 schema"));
  s.queue.followUp(userText("[from SME] then summarise"));
  await s.loop().run([userText("go")]);
  const lines = readFileSync(join(s.dir, "session.jsonl"), "utf8");
  expect(lines).toContain("use the v2 schema");
  expect(lines).toContain("then summarise");
  expect(lines.indexOf("use the v2 schema")).toBeLessThan(lines.indexOf("then summarise"));
});

test("loop: every tool call is traced in full (args, complete result, decision); denials too", async () => {
  const { TraceWriter, readTraces } = await import("@agileforge/shared");
  const s = setup([
    fake.toolCall("write", { path: "hello.txt", content: "hi\n" }, "c1"),
    fake.toolCall("shell", { command: "rm -rf /" }, "c2"),
    fake.text("done"),
  ]);
  const dir = join(s.dir, "trace");
  const tracer = new TraceWriter(dir, "dev-01");
  await s.loop({ beforeTool: [allowList(new Set(["read", "write"]))] }, { tracer }).run([userText("go")]);
  const recs = readTraces(dir);
  expect(recs.map((r) => [r.kind, r.name, r.ok])).toEqual([
    ["tool", "write", true],
    ["tool", "shell", false],
  ]);
  expect(recs[0]!.input).toEqual({ path: "hello.txt", content: "hi\n" });
  expect(JSON.stringify(recs[0]!.output)).toContain("hello.txt");
  expect(recs[0]!.taskId).toBe("T-1");
  expect(recs[1]!.meta?.decision).toBe("denied");
});

test("loop: getFollowUpMessages continues a run that would stop (pi agent-loop), until it returns none", async () => {
  // Live run: a local model replied with prose and a code block, the turn ended, nothing was written.
  const s = setup([
    fake.text("Here is the code:\n```python\nprint(1)\n```"),
    fake.toolCall("write", { path: "a.py", content: "print(1)\n" }, "c1"),
    fake.text("written"),
  ]);
  let asked = 0;
  const r = await s
    .loop(
      {},
      {
        getFollowUpMessages: () => (asked++ === 0 ? [userText("Nothing is written yet. Use the tools.")] : []),
      },
    )
    .run([userText("create a.py")]);
  expect(r).toMatchObject({ stopReason: "done", turns: 3, finalText: "written" });
  expect(readFileSync(join(s.root, "a.py"), "utf8")).toBe("print(1)\n");
  expect(asked).toBe(2);
});
