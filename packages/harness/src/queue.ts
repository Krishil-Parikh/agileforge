// Steering vs follow-up queues (copied semantics from pi-agent-core's getSteeringMessages/getFollowUpMessages,
// vendor/pi/packages/agent/src/agent-loop.ts): steering is delivered after the current tool call (interrupt now);
// follow-ups only when the agent would otherwise stop (after this step).
import type { Message } from "@agileforge/llm";

export type QueueMode = "all" | "one-at-a-time";

export class MessageQueue {
  private steering: Message[] = [];
  private followUps: Message[] = [];
  private waiters: Array<() => void> = [];

  constructor(private readonly mode: QueueMode = "all") {}

  steer(m: Message): void {
    this.steering.push(m);
    this.wake();
  }

  followUp(m: Message): void {
    this.followUps.push(m);
    this.wake();
  }

  takeSteering(): Message[] {
    return this.take(this.steering);
  }

  takeFollowUps(): Message[] {
    return this.take(this.followUps);
  }

  get pending(): number {
    return this.steering.length + this.followUps.length;
  }

  /** Resolves when any message arrives (used by an idle worker). */
  wait(signal?: AbortSignal): Promise<void> {
    if (this.pending) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      signal?.addEventListener("abort", () => resolve(), { once: true });
    });
  }

  private take(q: Message[]): Message[] {
    if (!q.length) return [];
    return this.mode === "one-at-a-time" ? [q.shift()!] : q.splice(0);
  }

  private wake(): void {
    for (const w of this.waiters.splice(0)) w();
  }
}

export const userText = (text: string): Message => ({ role: "user", content: [{ type: "text", text }] });
