// StreamEvent[] → final assistant message.
import { repairJson } from "../tools/schema.ts";
import {
  LLMRequestError,
  type Message,
  type ModelRef,
  type StopReason,
  type StreamEvent,
  type Usage,
} from "../types.ts";
import { addUsage, ZERO_USAGE } from "../usage/cost.ts";

export interface Accumulated {
  message: Message;
  usage: Usage;
  model: ModelRef;
  stopReason: StopReason;
  reasoning: string;
}

export class Accumulator {
  private text = "";
  private reasoning = "";
  private calls = new Map<string, { name: string; json: string; args?: unknown; meta?: Record<string, unknown> }>();
  private order: string[] = [];
  usage: Usage = ZERO_USAGE;
  model: ModelRef = { provider: "unknown", model: "unknown" };
  stopReason: StopReason = "end";
  done = false;

  push(ev: StreamEvent): void {
    switch (ev.type) {
      case "text_delta":
        this.text += ev.text;
        break;
      case "reasoning_delta":
        this.reasoning += ev.text;
        break;
      case "tool_call_start":
        if (!this.calls.has(ev.id)) {
          this.calls.set(ev.id, { name: ev.name, json: "" });
          this.order.push(ev.id);
        }
        break;
      case "tool_call_delta": {
        const c = this.calls.get(ev.id);
        if (c) c.json += ev.argsJsonDelta;
        break;
      }
      case "tool_call_end": {
        let c = this.calls.get(ev.id);
        if (!c) {
          c = { name: ev.name, json: "" };
          this.calls.set(ev.id, c);
          this.order.push(ev.id);
        }
        c.name = ev.name || c.name;
        c.args = ev.args;
        if (ev.providerMeta) c.meta = ev.providerMeta;
        break;
      }
      case "usage":
        this.usage = addUsage(this.usage, ev.usage);
        break;
      case "done":
        this.done = true;
        this.stopReason = ev.stopReason;
        this.model = ev.model;
        break;
      case "error":
        throw new LLMRequestError(ev.error);
    }
  }

  result(): Accumulated {
    const content: Message["content"] = [];
    if (this.text) content.push({ type: "text", text: this.text });
    for (const id of this.order) {
      const c = this.calls.get(id)!;
      const args = c.args ?? (c.json ? (repairJson(c.json) ?? {}) : {});
      content.push({
        type: "tool_call",
        id,
        name: c.name,
        args,
        ...(c.meta ? { providerMeta: c.meta } : {}),
      });
    }
    return {
      message: { role: "assistant", content },
      usage: this.usage,
      model: this.model,
      stopReason: this.stopReason,
      reasoning: this.reasoning,
    };
  }
}

export async function accumulate(events: AsyncIterable<StreamEvent>): Promise<Accumulated> {
  const acc = new Accumulator();
  for await (const ev of events) acc.push(ev);
  return acc.result();
}
