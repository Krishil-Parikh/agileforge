// What an OpenRouter error says about the key that was used. Error text is "<status>: <JSON body>" (pi-ai's
// formatProviderError); shapes below were seen from the live API on 2026-12-31 or are in its documentation.
import { retryAfterSeconds } from "../reliability/classify.ts";

export interface KeyVerdict {
  reason: "rate_limited" | "no_credits" | "rejected";
  /** How long to rest the key. */
  forMs: number;
  /** The key is refused for every model, not just this one. */
  everyModel?: boolean;
}

const SHORT_REST_MS = 20_000;
const NO_CREDITS_REST_MS = 5 * 60_000;
const REJECTED_REST_MS = 10 * 60_000;

/** undefined = not about the key, so another key would fail the same way. */
export function keyVerdict(message: string, now = Date.now()): KeyVerdict | undefined {
  const status = Number(/^\s*(\d{3})\b/.exec(message)?.[1] ?? /"code":\s*(\d{3})\b/.exec(message)?.[1]);
  if (status === 401) return { reason: "rejected", forMs: REJECTED_REST_MS, everyModel: true };
  if (status === 402) return { reason: "no_credits", forMs: NO_CREDITS_REST_MS };
  // 403 is also used for moderation, which no other key would change.
  if (status === 403 && /key limit|limit exceeded/i.test(message))
    return { reason: "no_credits", forMs: NO_CREDITS_REST_MS };
  if (status !== 429) return undefined;
  // OpenRouter's own limits carry the reset time (epoch ms): per minute, or midnight UTC for the free daily quota.
  const reset = Number(/X-RateLimit-Reset[^0-9]{1,6}(\d{13})/i.exec(message)?.[1]);
  if (reset > now) return { reason: "rate_limited", forMs: reset - now + 500 };
  const seconds = retryAfterSeconds(message);
  return { reason: "rate_limited", forMs: seconds === undefined ? SHORT_REST_MS : Math.max(1, seconds) * 1000 };
}
