import type { LLMError, LLMErrorKind } from "../types.ts";

const RULES: Array<[RegExp, LLMErrorKind, boolean]> = [
  [/\b429\b|rate.?limit|quota|resource.?exhausted|too many requests/i, "rate_limited", true],
  // "service is busy" / "saturated": 100milionseek's 503 upstream_busy|upstream_saturated, whose message carries no
  // status code (live run: classified unknown, so the router gave up on the first attempt). 524: Cloudflare timeout.
  [
    /\b(503|524|529)\b|overloaded|unavailable|try again (later|in a moment)|service is busy|upstream_(busy|saturated)/i,
    "overloaded",
    true,
  ],
  [/\b(401|403)\b|api.?key|unauthori[sz]ed|permission denied|invalid.*credential/i, "auth", false],
  [
    /context.?(length|window)|too many tokens|maximum context|prompt is too long|exceeds.*token/i,
    "context_overflow",
    false,
  ],
  [/\b(400|404|422)\b|invalid.?argument|bad request|not found|unsupported/i, "bad_request", false],
  [
    /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|network|socket|timed? ?out|unable to connect/i,
    "network",
    true,
  ],
  [/\b5\d\d\b|internal (server )?error/i, "overloaded", true],
];

export function classifyError(provider: string, e: unknown): LLMError {
  if (e && typeof e === "object" && "kind" in e && "retryable" in e) return e as LLMError;
  const message = e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e);
  for (const [re, kind, retryable] of RULES) {
    if (re.test(message)) {
      const retryAfter = retryAfterSeconds(message);
      return { kind, message, retryable, provider, ...(retryAfter !== undefined ? { retryAfter } : {}) };
    }
  }
  return { kind: "unknown", message, retryable: false, provider };
}

/**
 * Provider-suggested wait in seconds: "Retry-After: 12", Google's `"retryDelay": "33s"` and "Please retry in 33.5s",
 * and long forms like "retry in 13h56m" (a daily quota — callers fail over instead of waiting). Live run: the free
 * tier's 5 requests/minute 429 carried only Google's forms, so it was retried after 1-4 s and burned the fallback.
 */
export function retryAfterSeconds(message: string): number | undefined {
  const plain = /retry.?after[^0-9]{0,6}(\d+(?:\.\d+)?)/i.exec(message);
  if (plain) return Number(plain[1]);
  const delay = /retryDelay[^0-9]{0,8}(\d+(?:\.\d+)?)s/i.exec(message);
  if (delay) return Number(delay[1]);
  const hms = /retry in ((?:\d+(?:\.\d+)?\s*[hms]\s*)+)/i.exec(message);
  if (!hms) return undefined;
  let total = 0;
  for (const [, n, u] of hms[1]!.matchAll(/(\d+(?:\.\d+)?)\s*([hms])/gi)) {
    const unit = u!.toLowerCase();
    total += Number(n) * (unit === "h" ? 3600 : unit === "m" ? 60 : 1);
  }
  return total;
}
