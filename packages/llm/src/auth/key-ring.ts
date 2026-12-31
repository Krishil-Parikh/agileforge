// Several API keys for one provider. Limits are remembered per key and per model, because a key that has used up one
// model can still serve another. An agent keeps its key until that key is limited; new agents get the key that was
// used longest ago, so the load spreads before any limit is reached.
const ANY_MODEL = "*";

export interface KeyBlock {
  until: number;
  reason: string;
}

export class KeyRing {
  private readonly blocks = new Map<string, Map<string, KeyBlock>>();
  private readonly lastUsed = new Map<string, number>();
  private readonly bySession = new Map<string, string>();
  private uses = 0;

  constructor(
    private readonly keys: () => string[],
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.keys().length;
  }

  /** 1-based position, for messages: the key itself is never shown. */
  position(key: string): number {
    return this.keys().indexOf(key) + 1;
  }

  /** The key to use now, or undefined when every key is limited for this model or already tried. */
  pick(model: string, session: string, tried: ReadonlySet<string> = new Set()): string | undefined {
    const free = this.keys().filter((k) => !tried.has(k) && !this.blockOf(k, model));
    const mine = this.bySession.get(session);
    const key =
      mine && free.includes(mine)
        ? mine
        : free.sort((a, b) => (this.lastUsed.get(a) ?? 0) - (this.lastUsed.get(b) ?? 0))[0];
    if (!key) return undefined;
    this.lastUsed.set(key, ++this.uses);
    this.bySession.set(session, key);
    return key;
  }

  /** Rest a key for one model, or for every model when `model` is null (the key itself was refused). */
  block(key: string, model: string | null, forMs: number, reason: string): void {
    const m = this.blocks.get(key) ?? new Map<string, KeyBlock>();
    m.set(model ?? ANY_MODEL, { until: this.now() + forMs, reason });
    this.blocks.set(key, m);
  }

  blockOf(key: string, model: string): KeyBlock | undefined {
    const live = [ANY_MODEL, model]
      .map((id) => this.blocks.get(key)?.get(id))
      .filter((b): b is KeyBlock => !!b && b.until > this.now());
    return live.sort((a, b) => b.until - a.until)[0];
  }

  /** Milliseconds until the first key can serve this model again (0 = one is free now). */
  waitMs(model: string): number {
    const waits = this.keys().map((k) => Math.max(0, (this.blockOf(k, model)?.until ?? 0) - this.now()));
    return waits.length ? Math.min(...waits) : 0;
  }
}
