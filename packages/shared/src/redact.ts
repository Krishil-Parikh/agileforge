// Redacts anything that looks like a credential before it reaches logs or events (TA §22.3).
const PATTERNS: RegExp[] = [
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google API key
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g, // Anthropic / OpenAI style
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, // GitHub tokens
  /\bxox[abpr]-[A-Za-z0-9-]{10,}\b/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];
const KV = /\b((?:api[_-]?key|secret|token|password|passwd|authorization)\s*[=:]\s*)(["']?)([^\s"']{6,})\2/gi;
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/g;

export const REDACTED = "[REDACTED]";

export function redact(text: string, extraSecrets: readonly string[] = []): string {
  let out = text;
  for (const s of extraSecrets) if (s && s.length >= 6) out = out.split(s).join(REDACTED);
  for (const p of PATTERNS) out = out.replace(p, REDACTED);
  out = out.replace(BEARER, (_m, b: string) => `${b}${REDACTED}`);
  out = out.replace(KV, (_m, k: string, q: string) => `${k}${q}${REDACTED}${q}`);
  return out;
}

/** Deep-redacts string leaves of a JSON-like value. */
export function redactValue<T>(value: T, extraSecrets: readonly string[] = []): T {
  if (typeof value === "string") return redact(value, extraSecrets) as T;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, extraSecrets)) as T;
  if (value && typeof value === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) o[k] = redactValue(v, extraSecrets);
    return o as T;
  }
  return value;
}
