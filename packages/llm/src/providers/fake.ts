// Deterministic replay provider for tests: every other package's tests run without network or cost (TA §27.1).
// A script is a list of turns; each turn is the StreamEvents to emit for one request. A recorder captures real
// streams into the same JSONL format.
import { appendFileSync, readFileSync } from "node:fs";
import type { Message, ModelRef, StreamEvent, Usage } from "../types.ts";
import type { Provider, ProviderStreamRequest } from "./provider.ts";

export type FakeTurn = StreamEvent[] | ((req: ProviderStreamRequest) => StreamEvent[] | Promise<StreamEvent[]>);

export interface FakeOptions {
  turns?: FakeTurn[];
  /** When the script runs out: repeat the last turn, or emit a plain "ok" answer. */
  onExhausted?: "repeat_last" | "say_ok" | "error";
  available?: boolean;
  embedDim?: number;
}

const usage = (inputTokens: number, outputTokens: number): Usage => ({
  inputTokens,
  cachedInputTokens: 0,
  outputTokens,
  costUsd: 0,
});

/** Helpers to build scripted turns. */
export const fake = {
  text(text: string, model: ModelRef = { provider: "fake", model: "fake-model" }): StreamEvent[] {
    return [
      { type: "text_delta", text },
      { type: "usage", usage: usage(10, Math.ceil(text.length / 4)) },
      { type: "done", stopReason: "end", model },
    ];
  },
  toolCall(
    name: string,
    args: unknown,
    id = `call_${name}`,
    model: ModelRef = { provider: "fake", model: "fake-model" },
  ): StreamEvent[] {
    return [
      { type: "tool_call_start", id, name },
      { type: "tool_call_delta", id, argsJsonDelta: JSON.stringify(args) },
      { type: "tool_call_end", id, name, args },
      { type: "usage", usage: usage(20, 10) },
      { type: "done", stopReason: "tool_use", model },
    ];
  },
  error(kind: "rate_limited" | "overloaded" | "network" | "auth" | "unknown", message: string = kind): StreamEvent[] {
    return [
      {
        type: "error",
        error: { kind, message, retryable: kind !== "auth" && kind !== "unknown", provider: "fake" },
      },
    ];
  },
};

export class FakeProvider implements Provider {
  readonly id: string;
  readonly requests: ProviderStreamRequest[] = [];
  private i = 0;

  constructor(
    private opts: FakeOptions = {},
    id = "fake",
  ) {
    this.id = id;
  }

  supports(model: ModelRef): boolean {
    return model.provider === this.id;
  }

  async available(): Promise<boolean> {
    return this.opts.available ?? true;
  }

  async listModels(): Promise<string[]> {
    return ["fake-model"];
  }

  script(turns: FakeTurn[]): this {
    this.opts.turns = turns;
    this.i = 0;
    return this;
  }

  async *stream(req: ProviderStreamRequest): AsyncGenerator<StreamEvent> {
    this.requests.push(req);
    const turns = this.opts.turns ?? [];
    let turn = turns[this.i];
    if (turn === undefined) {
      const mode = this.opts.onExhausted ?? "say_ok";
      if (mode === "repeat_last" && turns.length) turn = turns[turns.length - 1];
      else if (mode === "error") turn = fake.error("unknown", "fake script exhausted");
      else turn = fake.text("ok", req.model);
    } else this.i++;
    const events = typeof turn === "function" ? await turn(req) : turn!;
    for (const ev of events) {
      if (req.signal?.aborted) {
        yield { type: "done", stopReason: "aborted", model: req.model };
        return;
      }
      yield ev.type === "done" ? { ...ev, model: req.model } : ev;
    }
  }

  async embed(texts: string[]): Promise<number[][]> {
    const dim = this.opts.embedDim ?? 8;
    return texts.map((t) => hashVector(t, dim));
  }
}

/** Deterministic bag-of-words vector so similar texts get similar embeddings in tests. */
export function hashVector(text: string, dim: number): number[] {
  const v = new Array<number>(dim).fill(0);
  for (const w of text.toLowerCase().split(/\W+/).filter(Boolean)) {
    let h = 2166136261;
    for (const c of w) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    v[Math.abs(h) % dim]! += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

// ---- recording ----
export interface RecordedTurn {
  request: { messages: Message[]; model: ModelRef };
  events: StreamEvent[];
}

export function loadRecording(path: string): FakeTurn[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => (JSON.parse(l) as RecordedTurn).events);
}

/** Wraps a real provider and appends each turn to a JSONL file. */
export function recordingProvider(inner: Provider, path: string): Provider {
  return {
    id: inner.id,
    supports: (m) => inner.supports(m),
    available: () => inner.available(),
    ...(inner.embed ? { embed: inner.embed.bind(inner) } : {}),
    async *stream(req) {
      const events: StreamEvent[] = [];
      for await (const ev of inner.stream(req)) {
        events.push(ev);
        yield ev;
      }
      const rec: RecordedTurn = { request: { messages: req.messages, model: req.model }, events };
      appendFileSync(path, `${JSON.stringify(rec)}\n`);
    },
  };
}
