// Per-provider concurrency cap + requests-per-minute window.
export interface LimiterConfig {
  concurrency: number;
  rpm: number;
}

export class Limiter {
  private active = 0;
  private waiters: Array<() => void> = [];
  private starts: number[] = [];

  constructor(
    private readonly cfg: LimiterConfig,
    private readonly now: () => number = Date.now,
  ) {}

  async acquire(signal?: AbortSignal): Promise<() => void> {
    for (;;) {
      signal?.throwIfAborted();
      const t = this.now();
      this.starts = this.starts.filter((s) => t - s < 60_000);
      if (this.active < this.cfg.concurrency && this.starts.length < this.cfg.rpm) {
        this.active++;
        this.starts.push(t);
        let released = false;
        return () => {
          if (released) return;
          released = true;
          this.active--;
          this.waiters.shift()?.();
        };
      }
      const waitMs = this.starts.length >= this.cfg.rpm ? 60_000 - (t - this.starts[0]!) + 5 : 0;
      await new Promise<void>((resolve) => {
        const timer = waitMs ? setTimeout(resolve, waitMs) : undefined;
        this.waiters.push(() => {
          if (timer) clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  get inFlight(): number {
    return this.active;
  }
}

export const DEFAULT_LIMITS: Record<string, LimiterConfig> = {
  ollama: { concurrency: 2, rpm: 600 },
  google: { concurrency: 8, rpm: 300 },
  // 100milionseek refuses a 6th concurrent request per account (429 session_limit_reached).
  hms: { concurrency: 5, rpm: 600 },
  openrouter: { concurrency: 8, rpm: 600 },
  fake: { concurrency: 64, rpm: 100_000 },
  local: { concurrency: 1, rpm: 100_000 },
};
