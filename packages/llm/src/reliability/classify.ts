import type { LLMError, LLMErrorKind } from "../types.ts";

const RULES: Array<[RegExp, LLMErrorKind, boolean]> = [
  [/\b429\b|rate.?limit|quota|resource.?exhausted|too many requests/i, "rate_limited", true],
  [/\b(503|529)\b|overloaded|unavailable|try again later/i, "overloaded", true],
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
      const m = /retry.?after[^0-9]{0,6}(\d+(?:\.\d+)?)/i.exec(message);
      return { kind, message, retryable, provider, ...(m ? { retryAfter: Number(m[1]) } : {}) };
    }
  }
  return { kind: "unknown", message, retryable: false, provider };
}
