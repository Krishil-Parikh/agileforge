// Heading chunker (TA §12.4): split markdown at headings, then pack/split to ~800 tokens.
// Tokens are estimated as ceil(chars / 4), the same estimate the harness compaction uses.

export const estimateTokens = (s: string): number => Math.ceil(s.length / 4);

export interface TextChunk {
  heading: string;
  text: string;
  tokens: number;
}

export function chunkMarkdown(md: string, opts: { target?: number; title?: string } = {}): TextChunk[] {
  const target = opts.target ?? 800;
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const sections: Array<{ heading: string; body: string[] }> = [{ heading: opts.title ?? "", body: [] }];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const h = !inFence && /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) sections.push({ heading: h[2]!.trim(), body: [] });
    else sections.at(-1)!.body.push(line);
  }
  const out: TextChunk[] = [];
  let pending: { heading: string; text: string } | null = null;
  const flush = () => {
    if (pending?.text.trim()) out.push({ ...pending, text: pending.text.trim(), tokens: estimateTokens(pending.text) });
    pending = null;
  };
  for (const s of sections) {
    const text = s.body.join("\n").trim();
    if (!text && !s.heading) continue;
    // Small sections merge forward so we don't index 20-token fragments.
    if (pending && estimateTokens(pending.text) + estimateTokens(text) <= target) {
      pending.text += `\n\n${s.heading ? `## ${s.heading}\n` : ""}${text}`;
      continue;
    }
    flush();
    if (estimateTokens(text) <= target) {
      pending = { heading: s.heading, text };
      continue;
    }
    // Oversized section: split on paragraphs, then hard-split very long paragraphs.
    let buf = "";
    for (const para of text.split(/\n{2,}/)) {
      const pieces = estimateTokens(para) > target ? para.match(new RegExp(`[\\s\\S]{1,${target * 4}}`, "g"))! : [para];
      for (const p of pieces) {
        if (buf && estimateTokens(buf) + estimateTokens(p) > target) {
          out.push({ heading: s.heading, text: buf.trim(), tokens: estimateTokens(buf) });
          buf = "";
        }
        buf += `${p}\n\n`;
      }
    }
    if (buf.trim()) pending = { heading: s.heading, text: buf.trim() };
  }
  flush();
  return out;
}
