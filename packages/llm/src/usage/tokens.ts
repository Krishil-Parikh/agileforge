// Rough token estimates before sending (context budgeting, compaction triggers). Not billing-accurate.
import type { Message } from "../types.ts";

/** ~4 chars per token for English/code; CJK counts ~1 char per token. */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (const ch of text) if (/[぀-ヿ㐀-鿿가-힯]/.test(ch)) cjk++;
  return Math.ceil((text.length - cjk) / 4 + cjk);
}

export function estimateMessageTokens(m: Message): number {
  let n = 4; // role/formatting overhead
  for (const p of m.content) {
    if (p.type === "text") n += estimateTextTokens(p.text);
    else if (p.type === "tool_call") n += 8 + estimateTextTokens(p.name + JSON.stringify(p.args ?? {}));
    else if (p.type === "tool_result") n += 6 + estimateTextTokens(p.content);
    else if (p.type === "image") n += 1000;
  }
  return n;
}

export function estimateTokens(messages: Message[]): number {
  return messages.reduce((n, m) => n + estimateMessageTokens(m), 0);
}
