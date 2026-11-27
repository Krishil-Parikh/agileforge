// Circuit breaker per model: after `threshold` consecutive failures the circuit opens for `cooldownMs`,
// during which the router skips straight to the next fallback. One trial request is allowed when half-open.
export class Circuit {
  private failures = 0;
  private openedAt: number | null = null;
  /** Provider-stated cooldown for the current opening (a daily quota says "retry in 8h49m"). */
  private openFor: number | null = null;

  constructor(
    private readonly threshold = 3,
    private readonly cooldownMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  get state(): "closed" | "open" | "half_open" {
    if (this.openedAt === null) return "closed";
    return this.now() - this.openedAt >= (this.openFor ?? this.cooldownMs) ? "half_open" : "open";
  }

  allow(): boolean {
    return this.state !== "open";
  }

  success(): void {
    this.failures = 0;
    this.openedAt = null;
    this.openFor = null;
  }

  failure(): void {
    this.failures++;
    if (this.failures >= this.threshold || this.state === "half_open") {
      this.openedAt = this.now();
      this.openFor = null;
    }
  }

  /** Force open (auth failure, provider not configured) — for `forMs` when the provider said how long. */
  trip(forMs?: number): void {
    this.failures = this.threshold;
    this.openedAt = this.now();
    this.openFor = forMs ?? null;
  }
}

export class Circuits {
  private map = new Map<string, Circuit>();
  constructor(private readonly factory: () => Circuit = () => new Circuit()) {}
  for(key: string): Circuit {
    let c = this.map.get(key);
    if (!c) {
      c = this.factory();
      this.map.set(key, c);
    }
    return c;
  }
}
