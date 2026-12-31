import React from 'react';

/** The Markdown the team writes: headings, lists, tables, quotes, code, bold, inline code, links. Text only ever becomes text, never HTML. */
export function Markdown({ text }: { text: string }) {
  return <div className="space-y-2.5 text-[13.5px] leading-[1.65] text-[#161616]">{blocks(text.replace(/^---\n[\s\S]*?\n---\n/, ''))}</div>;
}

function inline(text: string): React.ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g).map((part, i) => {
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) return <code key={i} className="rounded bg-[#F4F3EE] px-1 py-px text-[12px]">{part.slice(1, -1)}</code>;
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>;
    const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(part);
    if (link) return <a key={i} href={link[2]} target="_blank" rel="noreferrer" className="underline decoration-[#8E8E8E] underline-offset-2">{link[1]}</a>;
    return part;
  });
}

const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
const ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/;
const SPECIAL = /^(#{1,6} |```|>|\s*\|.*\||\s*(?:[-*+]|\d+[.)])\s|(?:---+|\*\*\*+)\s*$)/;

function blocks(text: string): React.ReactNode[] {
  const lines = text.split(/\r?\n/);
  const out: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const key = i;
    const heading = /^(#{1,6}) (.*)$/.exec(line);
    if (!line.trim()) { i += 1; continue; }
    if (line.startsWith('```')) {
      const body: string[] = [];
      for (i += 1; i < lines.length && !lines[i].startsWith('```'); i += 1) body.push(lines[i]);
      i += 1;
      out.push(<pre key={key} className="overflow-x-auto rounded-lg bg-[#F4F3EE] p-3 text-[12px] leading-5">{body.join('\n')}</pre>);
    } else if (heading) {
      const size = heading[1].length === 1 ? 'text-[20px]' : heading[1].length === 2 ? 'pt-2 text-[16px]' : 'pt-1 text-[14px]';
      out.push(<p key={key} role="heading" aria-level={Math.min(6, heading[1].length + 1)} className={`font-semibold tracking-tight ${size}`}>{inline(heading[2])}</p>);
      i += 1;
    } else if (/^(---+|\*\*\*+)\s*$/.test(line)) {
      out.push(<hr key={key} className="border-[#E2E0D9]" />);
      i += 1;
    } else if (/^\s*\|.*\|/.test(line)) {
      const rows: string[][] = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]); i += 1) if (!/^\s*\|[\s:|-]+\|?\s*$/.test(lines[i])) rows.push(cells(lines[i]));
      out.push(
        <div key={key} className="overflow-x-auto"><table className="text-[12.5px] [&_td]:border [&_td]:border-[#E2E0D9] [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-[#E2E0D9] [&_th]:bg-[#F4F3EE] [&_th]:px-2 [&_th]:py-1 [&_th]:text-left">
          <thead><tr>{rows[0]?.map((c, n) => <th key={n}>{inline(c)}</th>)}</tr></thead>
          <tbody>{rows.slice(1).map((r, n) => <tr key={n}>{r.map((c, m) => <td key={m}>{inline(c)}</td>)}</tr>)}</tbody>
        </table></div>,
      );
    } else if (line.startsWith('>')) {
      const body: string[] = [];
      for (; i < lines.length && lines[i].startsWith('>'); i += 1) body.push(lines[i].replace(/^> ?/, ''));
      out.push(<blockquote key={key} className="border-l-2 border-[#D5D3CA] pl-3 text-[#5B5B5B]">{inline(body.join(' '))}</blockquote>);
    } else if (ITEM.test(line)) {
      const items: { depth: number; text: string }[] = [];
      const ordered = /^\s*\d/.test(line);
      for (; i < lines.length && lines[i].trim(); i += 1) {
        const m = ITEM.exec(lines[i]);
        if (m) items.push({ depth: Math.floor(m[1].length / 2), text: m[2] });
        else if (/^\s/.test(lines[i]) && items.length) items[items.length - 1].text += ` ${lines[i].trim()}`;
        else break;
      }
      const List = ordered ? 'ol' : 'ul';
      out.push(<List key={key} className={`space-y-1 pl-5 ${ordered ? 'list-decimal' : 'list-disc'}`}>{items.map((it, n) => <li key={n} style={{ marginLeft: it.depth * 16 }}>{inline(it.text)}</li>)}</List>);
    } else {
      const body = [line];
      for (i += 1; i < lines.length && lines[i].trim() && !SPECIAL.test(lines[i]); i += 1) body.push(lines[i]);
      out.push(<p key={key} className="max-w-[80ch]">{inline(body.join(' '))}</p>);
    }
  }
  return out;
}
