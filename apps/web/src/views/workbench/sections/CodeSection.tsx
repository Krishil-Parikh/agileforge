import React, { useMemo, useState } from 'react';
import type { DiffEntry, GitView } from '../../../api/types';
import { useResource } from '../../../api/useResource';
import { useProject, useProjectData } from '../../../app/ProjectContext';
import { DiffText } from '../../../components/ui/DiffText';
import { when } from '../../../components/ui/format';
import { Choice, Empty, inputClass, Loaded, Section, Table } from '../../../components/ui/kit';

const TABS = [{ id: 'changes', label: 'Changes' }, { id: 'files', label: 'Files' }, { id: 'branches', label: 'Branches' }] as const;
const STATES = [{ id: 'merged', label: 'Merged' }, { id: 'committed', label: 'On branches' }, { id: 'reverted', label: 'Reverted' }] as const;

/** `item` is a task id: its changes come first. */
export function CodeSection({ item }: { item: string }) {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('changes');
  return (
    <Section title="Code" note="What the team has written, commit by commit and line by line." actions={<Choice label="View" value={tab} options={TABS} onChange={setTab} />}>
      {tab === 'changes' ? <Changes key={item} task={item} /> : tab === 'files' ? <Files /> : <Branches />}
    </Section>
  );
}

function Changes({ task }: { task: string }) {
  const { api, state } = useProject();
  const [kind, setKind] = useState<(typeof STATES)[number]['id']>('merged');
  const [filter, setFilter] = useState(task);
  const list = useProjectData<{ entries: DiffEntry[] }>(`diffs?state=${kind}&all=1`);
  const [selected, setSelected] = useState<DiffEntry | null>(null);
  const commits = useMemo(() => {
    const bySha = new Map<string, DiffEntry[]>();
    for (const e of list.data?.entries ?? []) {
      if (/(^|\/)graphify-out\//.test(e.path)) continue;
      if (filter && !`${e.taskId ?? ''} ${e.subject} ${e.path}`.toLowerCase().includes(filter.toLowerCase())) continue;
      bySha.set(e.sha, [...(bySha.get(e.sha) ?? []), e]);
    }
    return [...bySha.values()];
  }, [list.data, filter]);
  // Open on the team's own work; the memory notes AgileForge writes after each merge come second.
  const chosen = selected ?? commits.flat().find((e) => !e.path.startsWith('.team-memory/')) ?? commits[0]?.[0] ?? null;
  const diff = useResource<{ diff: string }>(chosen ? () => api.get(`diff?sha=${chosen.sha}&path=${encodeURIComponent(chosen.path)}`) : null, `${chosen?.sha}:${chosen?.path}`);
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-3"><Choice label="State" value={kind} options={STATES} onChange={(k) => { setKind(k); setSelected(null); }} /><input aria-label="Filter changes" placeholder="Filter by task, message or file" className={`${inputClass} max-w-72`} value={filter} onChange={(e) => { setFilter(e.target.value); setSelected(null); }} /></div>
      <Loaded from={list}>
        {() => commits.length === 0 ? <Empty>{filter ? 'No change matches this filter.' : 'No commits here yet.'}</Empty> : (
          <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
            <ul className="max-h-[70vh] space-y-3 overflow-y-auto pr-1 text-[13px]">
              {commits.map((files) => (
                <li key={files[0].sha}>
                  <p className="font-medium leading-snug">{files[0].subject}</p>
                  <p className="mb-1 text-[12px] text-[#5B5B5B]">{state.data?.agents.find((a) => a.id === files[0].agentId)?.displayName ?? 'AgileForge'}, {when(files[0].ts)}</p>
                  {files.map((f) => <button key={f.path} type="button" onClick={() => setSelected(f)} className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left ${chosen?.sha === f.sha && chosen.path === f.path ? 'bg-[#161616] text-white' : 'hover:bg-[#F4F3EE]'}`}><code className="min-w-0 flex-1 truncate text-[12px]" title={f.path}>{f.path}</code><span className="shrink-0 text-[12px] tabular-nums">+{f.added} −{f.removed}</span></button>)}
                </li>
              ))}
            </ul>
            <div className="min-w-0 rounded-xl border border-[#E2E0D9] bg-white p-3">{chosen && <><p className="mb-2 truncate text-[13px] font-medium">{chosen.path}</p><div className="max-h-[66vh] overflow-auto"><Loaded from={diff}>{(d) => <DiffText text={d.diff} />}</Loaded></div></>}</div>
          </div>
        )}
      </Loaded>
    </>
  );
}

interface BlameLine { line: number; text: string; sha: string; agentId: string | null; taskId: string | null }

function Files() {
  const { api, state } = useProject();
  const files = useProjectData<{ sha: string | null; files: string[] }>('files');
  const [filter, setFilter] = useState('');
  const [path, setPath] = useState<string | null>(null);
  const [who, setWho] = useState(false);
  const file = useResource<{ text: string }>(path ? () => api.get(`file?path=${encodeURIComponent(path)}`) : null, `file:${path}`);
  const blame = useResource<{ lines: BlameLine[] }>(path && who ? () => api.get(`blame?path=${encodeURIComponent(path)}`) : null, `blame:${path}:${who}`);
  return (
    <Loaded from={files}>
      {(f) => f.files.length === 0 ? <Empty>Nothing has been merged yet.</Empty> : (
        <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <div>
            <input aria-label="Find a file" placeholder="Find a file" className={`${inputClass} mb-2`} value={filter} onChange={(e) => setFilter(e.target.value)} />
            <ul className="max-h-[66vh] overflow-y-auto">{f.files.filter((p) => p.toLowerCase().includes(filter.toLowerCase())).slice(0, 500).map((p) => <li key={p}><button type="button" onClick={() => setPath(p)} className={`w-full truncate rounded px-2 py-1 text-left font-mono text-[12px] ${p === path ? 'bg-[#161616] text-white' : 'hover:bg-[#F4F3EE]'}`} title={p}>{p}</button></li>)}</ul>
          </div>
          <div className="min-w-0 rounded-xl border border-[#E2E0D9] bg-white p-3">
            {!path ? <p className="p-6 text-center text-[13px] text-[#5B5B5B]">Choose a file to read it.</p> : (
              <>
                <div className="mb-2 flex items-center justify-between gap-3 text-[13px]"><span className="truncate font-medium">{path}</span><label className="flex shrink-0 items-center gap-1.5"><input type="checkbox" checked={who} onChange={(e) => setWho(e.target.checked)} />Who wrote each line</label></div>
                <div className="max-h-[66vh] overflow-auto">
                  {who
                    ? <Loaded from={blame}>{(b) => <pre className="text-[12px] leading-5">{b.lines.map((l) => <div key={l.line} className="flex min-w-max gap-3"><span className="w-44 shrink-0 truncate text-[#5B5B5B]">{state.data?.agents.find((a) => a.id === l.agentId)?.displayName ?? 'AgileForge'} {l.taskId}</span><span className="w-8 shrink-0 text-right text-[#8E8E8E]">{l.line}</span><span>{l.text}</span></div>)}</pre>}</Loaded>
                    : <Loaded from={file}>{(x) => <pre className="text-[12px] leading-5">{x.text}</pre>}</Loaded>}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </Loaded>
  );
}

const label = (x: unknown): string => (typeof x === 'string' ? x : ((x as { taskId?: string })?.taskId ?? JSON.stringify(x)));

function Branches() {
  const git = useProjectData<GitView>('git', 10_000);
  const { state } = useProject();
  return (
    <Loaded from={git}>
      {(g) => (
        <>
          <dl className="mb-5 grid max-w-[640px] grid-cols-[170px_1fr] gap-y-1 text-[13px] [&_dt]:text-[#5B5B5B]">
            <dt>Repository</dt><dd className="break-all">{state.data?.project.repoPath}</dd>
            <dt>Integrated branch</dt><dd>{g.integratedSha ? `integrated at ${g.integratedSha.slice(0, 10)}` : 'Not created yet'}</dd>
            <dt>Merging now</dt><dd>{g.queue.current ? label(g.queue.current) : 'Nothing'}</dd>
            <dt>Waiting to merge</dt><dd>{g.queue.queue.length ? g.queue.queue.map(label).join(', ') : 'Nothing'}</dd>
            <dt>Saved checkpoints</dt><dd>{g.shadowRefs}</dd>
          </dl>
          {g.worktrees.length === 0 ? <Empty>No agent has a branch open right now.</Empty> : <Table head={['Branch', 'Ahead', 'Behind', 'Folder']}>{g.worktrees.map((w) => <tr key={w.path}><td className="font-mono text-[12px]">{w.branch}</td><td>{w.ahead}</td><td>{w.behind}</td><td className="break-all text-[12px] text-[#5B5B5B]">{w.path}</td></tr>)}</Table>}
          {g.conflicts.length > 0 && <><h3 className="mb-2 mt-6 text-[14px] font-semibold">Merge conflicts</h3><Table head={['Task', 'Files']}>{g.conflicts.map((c, i) => <tr key={i}><td>{c.taskId}</td><td className="text-[12px]">{c.files.join(', ')}</td></tr>)}</Table></>}
        </>
      )}
    </Loaded>
  );
}
