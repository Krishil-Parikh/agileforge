/** `$0.00` (design §4.4). */
export const formatUsd = (usd: number) => `$${usd.toFixed(2)}`;
/** `12k`, `1.4M`, `950` tokens. */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}
export const shortSha = (sha: string) => sha.slice(0, 7);
