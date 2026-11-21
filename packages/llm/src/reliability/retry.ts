import type { LLMError } from "../types.ts";

export interface RetryPolicy {
  maxRetries: number;
  baseMs: number;
  maxMs: number;
}
export const DEFAULT_RETRY: RetryPolicy = { maxRetries: 3, baseMs: 1000, maxMs: 30_000 };

/** Delay before retry `attempt` (0-based), honouring provider retry-after; full jitter. */
export function backoffMs(attempt: number, err: LLMError, p: RetryPolicy = DEFAULT_RETRY, rand = Math.random): number {
  if (err.retryAfter !== undefined) return Math.min(p.maxMs, err.retryAfter * 1000);
  const cap = Math.min(p.maxMs, p.baseMs * 2 ** attempt);
  return Math.round(cap / 2 + (rand() * cap) / 2);
}

export function shouldRetry(err: LLMError, attempt: number, p: RetryPolicy = DEFAULT_RETRY): boolean {
  return err.retryable && attempt < p.maxRetries;
}
