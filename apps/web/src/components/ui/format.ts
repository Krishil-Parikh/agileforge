export const usd = (n: number) => (n > 0 && n < 0.01 ? 'under $0.01' : `$${n.toFixed(2)}`);
export const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n.toLocaleString());
export const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour12: false });
export const when = (ts: number) => new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}
/** `sprint_active` → "Sprint active". */
/** Ids whose plain form would read as jargon. */
const NAMED: Record<string, string> = { sme_review: 'Document review', qa: 'QA', docs_draft: 'Writing documents', sme: 'You' };

export const words = (id: string) => { if (NAMED[id]) return NAMED[id]; const t = id.replace(/[_.-]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
