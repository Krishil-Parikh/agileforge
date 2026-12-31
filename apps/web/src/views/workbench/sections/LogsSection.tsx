import React, { useState } from 'react';
import type { TraceRow } from '../../../api/types';
import { useResource } from '../../../api/useResource';
import { useProject } from '../../../app/ProjectContext';
import { clock } from '../../../components/ui/format';
import { Button, Choice, Empty, inputClass, Loaded, Section, Tag } from '../../../components/ui/kit';

const KINDS = [{ id: 'llm,tool', label: 'All calls' }, { id: 'llm', label: 'Model calls' }, { id: 'tool', label: 'Tool calls' }, { id: 'memory', label: 'Memory' }] as const;

/** Every model and tool call with its full input and output. */
export function LogsSection() {
  const { api, state } = useProject();
  const [kind, setKind] = useState<(typeof KINDS)[number]['id']>('llm,tool');
  const [agent, setAgent] = useState('');
  const [query, setQuery] = useState('');
  const [text, setText] = useState('');
  const [limit, setLimit] = useState(100);
  const [open, setOpen] = useState<string | null>(null);
  const params = new URLSearchParams({ summary: '1', limit: String(limit), kind, ...(agent ? { agent } : {}), ...(text ? { q: text } : {}) }).toString();
  const rows = useResource<TraceRow[]>(() => api.get(`traces?${params}`), params, 5000);
  return (
    <Section title="Logs" note="The exact text sent to each model and tool, and what came back.">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Choice label="Kind" value={kind} options={KINDS} onChange={setKind} />
        <select aria-label="Agent" className="rounded-lg border border-[#D5D3CA] bg-white px-2 py-1.5 text-[13px]" value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">Everyone</option>{state.data?.agents.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}</select>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setText(query.trim()); }}><input aria-label="Search the logs" placeholder="Search inside calls" className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} /><Button type="submit">Search</Button></form>
      </div>
      <Loaded from={rows}>
        {(list) => list.length === 0 ? <Empty>No calls match.</Empty> : (
          <ol className="divide-y divide-[#EDECE7] border-y border-[#E2E0D9] text-[13px]">
            {[...list].sort((a, b) => b.ts - a.ts).map((t) => (
              <li key={t.id}>
                <button type="button" aria-expanded={open === t.id} onClick={() => setOpen(open === t.id ? null : t.id)} className="grid w-full grid-cols-[70px_110px_130px_60px_minmax(0,1fr)] items-baseline gap-3 px-1 py-1.5 text-left hover:bg-[#F4F3EE]">
                  <span className="text-[12px] tabular-nums text-[#5B5B5B]">{clock(t.ts)}</span><span className="truncate text-[12px] text-[#5B5B5B]">{state.data?.agents.find((a) => a.id === t.agentId)?.displayName ?? t.agentId ?? 'AgileForge'}</span><span className="truncate font-medium">{t.name}</span><span className="text-right text-[12px] tabular-nums text-[#5B5B5B]">{t.durationMs < 1000 ? `${t.durationMs} ms` : `${(t.durationMs / 1000).toFixed(1)} s`}</span><span className="truncate">{!t.ok && <Tag tone="bad">Failed</Tag>} {t.preview}</span>
                </button>
                {open === t.id && <Body id={t.id} />}
              </li>
            ))}
          </ol>
        )}
      </Loaded>
      {rows.data && rows.data.length >= limit && limit < 2000 && <Button className="mt-3" onClick={() => setLimit((n) => Math.min(2000, n + 300))}>Show older</Button>}
    </Section>
  );
}

const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2) ?? '');

function Body({ id }: { id: string }) {
  const { api } = useProject();
  const trace = useResource<TraceRow>(() => api.get<TraceRow | null>(`traces?limit=2000&id=${encodeURIComponent(id)}`).then((t) => { if (!t) throw new Error('This call is no longer in the log.'); return t; }), id);
  return <div className="mb-3 px-1"><Loaded from={trace}>{(t) => <div className="grid gap-3 lg:grid-cols-2">{([['Sent', t.input], ['Came back', t.output]] as const).map(([title, value]) => <div key={title} className="min-w-0"><h4 className="mb-1 text-[12.5px] font-semibold">{title}</h4><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[#F4F3EE] p-3 text-[12px]">{show(value)}</pre></div>)}</div>}</Loaded></div>;
}
