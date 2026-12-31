import React, { useState } from 'react';
import type { Ingest } from '../../../api/types';
import { useResource } from '../../../api/useResource';
import { useProject, useProjectData } from '../../../app/ProjectContext';
import { navigate, projectHref } from '../../../app/route';
import { Markdown } from '../../../components/ui/Markdown';
import { words } from '../../../components/ui/format';
import { Button, Card, Choice, Empty, inputClass, Loaded, Section, Table } from '../../../components/ui/kit';

const TABS = [{ id: 'notes', label: 'Shared notes' }, { id: 'private', label: 'Private notes' }, { id: 'graph', label: 'Code graph' }, { id: 'sources', label: 'What was read' }] as const;
type Tab = (typeof TABS)[number]['id'];

/** `item` is a note path to open. */
export function KnowledgeSection({ item }: { item: string }) {
  const [tab, setTab] = useState<Tab>('notes');
  return (
    <Section title="Memory" note="What the team knows and where it learned it. The Control Plane draws the same notes as a graph." actions={<Choice label="Memory" value={tab} options={TABS} onChange={setTab} />}>
      {tab === 'notes' ? <Notes path={item} /> : tab === 'private' ? <Private /> : tab === 'graph' ? <CodeGraph /> : <Sources />}
    </Section>
  );
}

interface Tree { notes: { path: string; type: string; status: string; title: string }[]; private: { agentId: string; notes: number }[] }
interface Hit { path: string; heading: string; text: string }

function Notes({ path }: { path: string }) {
  const { api } = useProject();
  const tree = useProjectData<Tree>('memory/tree');
  const lint = useProjectData<{ path: string; rule: string; message: string }[]>('memory/lint');
  const proposals = useProjectData<{ approvalId: string }[]>('memory/proposals');
  const [query, setQuery] = useState('');
  const [asked, setAsked] = useState('');
  const hits = useResource<{ hits: Hit[] }>(asked.length > 1 ? () => api.get(`memory/search?k=15&q=${encodeURIComponent(asked)}`) : null, `search:${asked}`);
  const note = useResource<{ body: string }>(path ? () => api.get(`memory/note?path=${encodeURIComponent(path)}`) : null, `note:${path}`);
  const open = (p: string) => navigate(projectHref(api.id, 'workbench', 'memory', p));
  const Row = ({ to, title, sub }: { to: string; title: string; sub: string }) => <button type="button" onClick={() => open(to)} className={`mb-0.5 block w-full rounded px-2 py-1.5 text-left ${to === path ? 'bg-[#161616] text-white' : 'hover:bg-[#F4F3EE]'}`}><span className="line-clamp-2 text-[13px] font-medium">{title}</span><span className={`block truncate text-[12px] ${to === path ? 'text-white/70' : 'text-[#5B5B5B]'}`}>{sub}</span></button>;
  return (
    <div className="grid gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
      <div>
        <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); setAsked(query.trim()); }}><input aria-label="Search the notes" placeholder="Search the notes" className={inputClass} value={query} onChange={(e) => { setQuery(e.target.value); if (!e.target.value) setAsked(''); }} /><Button type="submit">Search</Button></form>
        <div className="max-h-[66vh] overflow-y-auto">
          {asked
            ? <Loaded from={hits}>{(h) => h.hits.length === 0 ? <Empty>Nothing matches “{asked}”.</Empty> : <>{h.hits.map((x, i) => <Row key={i} to={x.path} title={x.heading} sub={x.text.replace(/\s+/g, ' ')} />)}</>}</Loaded>
            : <Loaded from={tree}>{(t) => t.notes.length === 0 ? <Empty>No notes yet.</Empty> : <>{t.notes.map((n) => <Row key={n.path} to={n.path} title={n.title} sub={`${words(n.type)}${n.status === 'active' ? '' : `, ${n.status}`}`} />)}</>}</Loaded>}
        </div>
      </div>
      <div className="min-w-0 space-y-4">
        <Card className="p-6">{path ? <Loaded from={note}>{(n) => <Markdown text={n.body} />}</Loaded> : <p className="py-8 text-center text-[13px] text-[#5B5B5B]">Choose a note to read it.</p>}</Card>
        {!!proposals.data?.length && <p className="text-[13px]">{proposals.data.length} change{proposals.data.length === 1 ? '' : 's'} to the notes proposed by agents. <a className="underline" href={projectHref(api.id, 'workbench', 'decisions')}>See decisions</a></p>}
        {!!lint.data?.length && <details className="text-[13px]"><summary className="cursor-pointer text-[#5B5B5B]">{lint.data.length} formatting remarks</summary><ul className="mt-2 space-y-1 text-[12px]">{lint.data.map((l, i) => <li key={i}><code>{l.path}</code>: {l.message}</li>)}</ul></details>}
      </div>
    </div>
  );
}

function Private() {
  const { api, state } = useProject();
  const [agent, setAgent] = useState('');
  const id = agent || state.data?.agents.find((a) => a.role === 'developer')?.id || '';
  const notes = useResource<{ notes: { path: string; mtime: number; text: string }[] }>(id ? () => api.get(`memory/private/${encodeURIComponent(id)}`) : null, `private:${id}`);
  return (
    <>
      <select aria-label="Agent" className={`${inputClass} mb-4 max-w-64`} value={id} onChange={(e) => setAgent(e.target.value)}>{state.data?.agents.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}</select>
      <Loaded from={notes}>{(n) => n.notes.length === 0 ? <Empty>This agent has written nothing down for itself.</Empty> : <div className="space-y-4">{n.notes.map((x) => <Card key={x.path} className="p-5"><p className="mb-2 text-[12px] text-[#5B5B5B]">{x.path}</p><Markdown text={x.text} /></Card>)}</div>}</Loaded>
    </>
  );
}

interface GraphNode { id: string; label: string; kind: string; file: string; line?: number; degree?: number }
interface Summary { available: boolean; nodes: number; edges: number; files: number; hubs: GraphNode[] }

function CodeGraph() {
  const { api } = useProject();
  const summary = useProjectData<Summary>('graph/summary');
  const [query, setQuery] = useState('');
  const [node, setNode] = useState<GraphNode | null>(null);
  const found = useResource<{ nodes: GraphNode[] }>(query.trim().length > 1 ? () => api.get(`graph?q=${encodeURIComponent(query.trim())}`) : null, `find:${query.trim()}`);
  const near = useResource<{ neighbours: { node: GraphNode; via: string; dir: 'in' | 'out' }[] }>(node ? () => api.get(`graph?id=${encodeURIComponent(node.id)}`) : null, `near:${node?.id}`);
  return (
    <Loaded from={summary}>
      {(s) => !s.available ? <Empty>The graph is built when the repository is first read.</Empty> : (
        <>
          <p className="mb-3 text-[13px] text-[#5B5B5B]">{s.nodes} symbols and headings in {s.files} files, {s.edges} connections.</p>
          <input aria-label="Find a symbol" placeholder="Find a function, class or heading" className={`${inputClass} mb-4 max-w-96`} value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="grid gap-5 lg:grid-cols-2">
            <Table head={[query.trim().length > 1 ? 'Found' : 'Most connected', 'Where']}>{(query.trim().length > 1 ? found.data?.nodes ?? [] : s.hubs).map((n) => <tr key={n.id} className={n.id === node?.id ? 'bg-[#F4F3EE]' : ''}><td><button type="button" className="text-left font-medium underline" onClick={() => setNode(n)}>{n.label}</button></td><td className="text-[12px] text-[#5B5B5B]">{n.file}{n.line ? `:${n.line}` : ''}</td></tr>)}</Table>
            {node && <Card><h3 className="mb-2 text-[14px] font-semibold">{node.label}</h3><Loaded from={near}>{(x) => x.neighbours.length === 0 ? <p className="text-[13px]">Connected to nothing.</p> : <ul className="space-y-1 text-[13px]">{x.neighbours.map((e, i) => <li key={i}><span className="text-[#5B5B5B]">{e.dir === 'in' ? `${words(e.via).toLowerCase()} by` : words(e.via).toLowerCase()} </span><button type="button" className="underline" onClick={() => setNode(e.node)}>{e.node.label}</button></li>)}</ul>}</Loaded></Card>}
          </div>
        </>
      )}
    </Loaded>
  );
}

function Sources() {
  const ingest = useProjectData<Ingest>('ingest');
  return (
    <Loaded from={ingest}>
      {({ report: r }) => !r ? <Empty>The team has not read the repository yet.</Empty> : (
        <div className="space-y-4 text-[13px]">
          <p>{r.memory?.notes ?? 0} notes, {r.graph?.files ?? 0} source files. Search uses {r.memory?.embedModel ?? 'keywords only'}.</p>
          {!!r.datasets?.length && <Table head={['Dataset', 'Rows', 'Columns']}>{r.datasets.map((d) => <tr key={d.name}><td>{d.name}</td><td>{d.rows}</td><td>{d.columns}</td></tr>)}</Table>}
          {!!r.documents?.length && <Table head={['Document', 'Kind']}>{r.documents.map((d) => <tr key={d.note}><td>{d.note}</td><td>{d.kind}</td></tr>)}</Table>}
          {!!r.errors?.length && <pre className="whitespace-pre-wrap rounded-lg bg-[#FDECEC] p-3 text-[12px]">{JSON.stringify(r.errors, null, 2)}</pre>}
        </div>
      )}
    </Loaded>
  );
}
