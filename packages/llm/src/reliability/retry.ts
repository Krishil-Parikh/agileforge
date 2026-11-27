import type { LLMError } from "../types.ts";

export interface RetryPolicy {
  maxRetries: number;
  baseMs: number;
  maxMs: number;
}
export const DEFAULT_RETRY: RetryPolicy = { maxRetries: 3, baseMs: 1000, maxMs: 30_000 };
/** A provider-requested wait up to this long is honoured on the same model; anything longer fails over now. */
export const MAX_WAIT_MS = 65_000;

/** Delay before retry `attempt` (0-based), honouring provider retry-after; full jitter. */
export function backoffMs(attempt: number, err: LLMError, p: RetryPolicy = DEFAULT_RETRY, rand = Math.random): number {
  if (err.retryAfter !== undefined) return Math.min(MAX_WAIT_MS, err.retryAfter * 1000 + 250);
  const cap = Math.min(p.maxMs, p.baseMs * 2 ** attempt);
  return Math.round(cap / 2 + (rand() * cap) / 2);
}

export function shouldRetry(err: LLMError, attempt: number, p: RetryPolicy = DEFAULT_RETRY): boolean {
  if (err.retryAfter !== undefined && err.retryAfter * 1000 > MAX_WAIT_MS) return false; // daily quota: fail over
  return err.retryable && attempt < p.maxRetries;
}
