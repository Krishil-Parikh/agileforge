import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Daemon } from '../../api/daemon';
import type { ProjectSummary } from '../../api/types';
import { useAction, useResource } from '../../api/useResource';
import { navigate, projectHref } from '../../app/route';
import { words } from '../ui/format';
import { Outcome } from '../ui/kit';

interface Spec { name: string; args?: string; summary: string; project?: boolean; screen?: string; runs: boolean }
interface Entry { key: string; title: string; note: string; act: () => void }

const PAGES: [string, string][] = [['board', 'Board'], ['decisions', 'Decisions'], ['documents', 'Documents'], ['team', 'Team'], ['code', 'Code'], ['quality', 'Quality'], ['activity', 'Activity'], ['memory', 'Memory'], ['oversight', 'Oversight'], ['costs', 'Costs'], ['timeline', 'Timeline'], ['logs', 'Logs']];

/** Ctrl+K: go anywhere, or run any `virtualpod` command by typing it. */
export function CommandPalette({ daemon, projectId, onClose }: { daemon: Daemon; projectId: string | null; onClose: () => void }) {
  const specs = useResource(() => daemon.tool<Spec[]>('commands'), 'commands');
  const projects = useResource(() => daemon.get<ProjectSummary[]>('/projects'), 'palette-projects');
  const [line, setLine] = useState('');
  const [at, setAt] = useState(0);
  const [result, setResult] = useState<string | null>(null);
  const action = useAction();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  const query = line.trim().toLowerCase().replace(/^\//, '');
  const run = () => void action.run(async () => {
    setResult(null);
    const out = await daemon.tool<{ message: string | null; data: unknown }>('commands', { line: line.trim(), projectId });
    setResult([out.message, out.data ? JSON.stringify(out.data, null, 2) : null].filter(Boolean).join('\n\n') || 'Done.');
  });

  const entries = useMemo<Entry[]>(() => {
    const go = (href: string) => () => { navigate(href); onClose(); };
    const typed = (specs.data ?? []).filter((s) => s.runs && query && (query === s.name || query.startsWith(`${s.name} `)) && (!s.project || projectId));
    const list: Entry[] = [
      ...typed.map((s) => ({ key: `run:${s.name}`, title: `Run ${line.trim()}`, note: s.summary, act: run })),
      ...(projectId ? PAGES.map(([id, label]) => ({ key: id, title: label, note: 'Page', act: go(projectHref(projectId, 'workbench', id)) })) : []),
      { key: 'all', title: 'All projects', note: 'Page', act: go('#/') },
      { key: 'new', title: 'New project', note: 'Page', act: go('#/new') },
      { key: 'machine', title: 'This machine', note: 'Page', act: go('#/machine') },
      ...(projects.data ?? []).map((p) => ({ key: p.id, title: p.name, note: `Project, ${words(p.phase).toLowerCase()}`, act: go(projectHref(p.id)) })),
      ...(specs.data ?? []).filter((s) => s.runs && (!s.project || projectId) && !typed.includes(s)).map((s) => ({ key: `cmd:${s.name}`, title: `${s.name}${s.args ? ` ${s.args}` : ''}`, note: s.summary, act: () => { setLine(`${s.name}${s.args ? ' ' : ''}`); input.current?.focus(); } })),
    ];
    return query ? list.filter((e) => e.key.startsWith('run:') || `${e.title} ${e.note}`.toLowerCase().includes(query)) : list;
  }, [specs.data, projects.data, query, line, projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = Math.min(at, Math.max(0, entries.length - 1));
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(entries.length - 1, selected + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(0, selected - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); entries[selected]?.act(); }
  };
  return (
    <div className="fixed inset-0 z-[120] flex items-start justify-center bg-[#161616]/25 pt-[12vh]" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Command palette" className="flex max-h-[70vh] w-[min(620px,92vw)] flex-col overflow-hidden rounded-xl border border-[#D5D3CA] bg-white shadow-2xl" onClick={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <input ref={input} aria-label="Search or type a command" placeholder="Go to a page or project, or type a command" className="border-b border-[#E2E0D9] px-4 py-3 text-[15px] focus:outline-none" value={line} onChange={(e) => { setLine(e.target.value); setAt(0); setResult(null); action.clear(); }} />
        {(action.error || action.busy || result) && <div className="border-b border-[#E2E0D9] p-3">{action.busy ? <p role="status" className="text-[13px]">Running…</p> : result ? <pre role="status" className="max-h-64 overflow-auto whitespace-pre-wrap text-[12px]">{result}</pre> : <Outcome action={action} />}</div>}
        <ul className="overflow-y-auto p-1.5">
          {entries.map((e, i) => <li key={e.key}><button type="button" onMouseMove={() => setAt(i)} onClick={e.act} className={`flex w-full items-baseline justify-between gap-4 rounded-lg px-3 py-2 text-left ${i === selected ? 'bg-[#F4F3EE]' : ''}`}><span className="truncate text-[13.5px] font-medium">{e.title}</span><span className="shrink-0 text-[12px] text-[#5B5B5B]">{e.note}</span></button></li>)}
          {entries.length === 0 && <li className="px-3 py-6 text-center text-[13px] text-[#5B5B5B]">Nothing matches.</li>}
        </ul>
      </div>
    </div>
  );
}

/** Opens on Ctrl+K or Cmd+K anywhere. */
export function usePaletteKey(open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
}
