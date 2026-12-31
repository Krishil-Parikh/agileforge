import React, { useState } from 'react';
import { LiveTerminal } from '../../../components/common/LiveTerminal';
import type { AgentDetail, AgentView } from '../../../api/types';
import { useAction, useResource } from '../../../api/useResource';
import { useProject } from '../../../app/ProjectContext';
import { navigate, projectHref } from '../../../app/route';
import { clock, count, usd, words } from '../../../components/ui/format';
import { Button, Card, Empty, inputClass, Loaded, Outcome, Section, Tag } from '../../../components/ui/kit';
import { useWorkspace } from '../../../state/WorkspaceProvider';
import { Roster } from '../Roster';

const MODES = ['planning', 'development', 'debugging', 'review', 'integration', 'tool_failure', 'meeting'];
const TOPICS = ['debugging', 'architecture', 'security', 'performance'];

export function TeamSection({ item }: { item: string }) {
  const { api, state } = useProject();
  return (
    <Loaded from={state}>
      {(s) => (
        <>
          <Section title="Team">
            {s.agents.length === 0 ? <Empty>The team is formed once the repository has been read.</Empty> : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {s.agents.map((a) => (
                  <button key={a.id} type="button" aria-pressed={a.id === item} onClick={() => navigate(projectHref(api.id, 'workbench', 'team', a.id === item ? '' : a.id))} className={`rounded-xl border bg-white p-4 text-left hover:border-[#161616] ${a.id === item ? 'border-[#161616]' : 'border-[#E2E0D9]'}`}>
                    <span className="flex items-center justify-between gap-2"><span className="font-semibold">{a.displayName}</span><Tag tone={a.status === 'working' ? 'live' : a.status === 'paused' ? 'warn' : 'neutral'}>{words(a.status)}</Tag></span>
                    <span className="mt-1 line-clamp-2 min-h-9 text-[13px] text-[#5B5B5B]">{a.doing ?? (a.taskId ? `On ${a.taskId}` : 'Between tasks')}</span>
                    <span className="mt-2 block text-[12px] tabular-nums text-[#5B5B5B]">{count(a.tokensIn + a.tokensOut)} tokens, {usd(a.costUsd)}</span>
                  </button>
                ))}
              </div>
            )}
          </Section>
          {s.agents.some((a) => a.id === item) && <AgentPanel key={item} id={item} />}
          <Section title="Seats" note="Who the team is made of and which model each of them uses."><Roster /></Section>
          {!!s.contracts?.length && <Section title="Agreed interfaces" note="Contracts between agents working on different parts."><ul className="space-y-1 text-[13px]">{s.contracts.map((c) => <li key={c.id}><span className="font-medium">{c.name}</span> version {c.version}, {words(c.status).toLowerCase()}, owned by {c.ownerAgentId}{c.consumerAgentIds.length ? `, used by ${c.consumerAgentIds.join(', ')}` : ''}</li>)}</ul></Section>}
          {!!s.leases?.length && <Section title="Reserved files" note="While an agent holds these, nobody else writes to them."><ul className="space-y-1 text-[13px]">{s.leases.map((l, i) => <li key={i}><code className="text-[12px]">{l.pattern}</code> {l.agentId}, {l.taskId}</li>)}</ul></Section>}
        </>
      )}
    </Loaded>
  );
}

function AgentPanel({ id }: { id: string }) {
  const { api, tick, state } = useProject();
  const { snapshot } = useWorkspace();
  const detail = useResource<AgentDetail>(() => api.get(`agents/${id}`), `${id}:${tick}`, 5000);
  const known: AgentView | undefined = state.data?.agents.find((a) => a.id === id);
  const [text, setText] = useState('');
  const [later, setLater] = useState(false);
  const [topic, setTopic] = useState(TOPICS[0]);
  const action = useAction();
  const post = (verb: string, body: unknown, done: string) => action.run(() => api.post(`agents/${id}/${verb}`, body), done).then((ok) => { state.reload(); return ok; });
  if (!known) return null;
  const terminal = snapshot.agents.find((a) => a.id === `agent-${id}` || (known.role === 'scrum_master' && a.id === 'agent-sm'))?.terminal;
  return (
    <Card className="mb-8">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-[16px] font-semibold">{known.displayName} <span className="text-[13px] font-normal text-[#5B5B5B]">{words(known.mode).toLowerCase()} mode, {known.modelProfile} model{known.skills.length ? `, ${known.skills.join(', ')}` : ''}</span></h3>
        <div className="flex gap-2">
          {known.status === 'paused' ? <Button disabled={action.busy} onClick={() => void post('resume', {}, 'Resumed.')}>Resume</Button> : <Button disabled={action.busy} onClick={() => void post('pause', {}, 'Paused.')}>Pause</Button>}
          <Button disabled={action.busy} onClick={() => void post('restart', {}, 'Restarted.')}>Restart</Button>
        </div>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="min-w-0"><LiveTerminal lines={terminal ?? []} agentName={known.displayName} /></div>
        <div className="space-y-4">
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void post('message', { text: text.trim(), followUp: later }, 'Sent.').then((ok) => { if (ok) setText(''); }); }}>
            <textarea aria-label={`Message to ${known.displayName}`} placeholder="Tell this agent something" className={`${inputClass} min-h-20`} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="flex items-center justify-between gap-2"><label className="flex items-center gap-1.5 text-[13px]"><input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} />After the current step is finished</label><Button type="submit" disabled={action.busy || !text.trim()}>Send</Button></div>
          </form>
          <div className="flex flex-wrap gap-2">
            <select aria-label="Mode" className="rounded-lg border border-[#D5D3CA] bg-white px-2 py-1.5 text-[13px]" value="" onChange={(e) => e.target.value && void post('mode', { mode: e.target.value }, 'Asked to switch mode.')}><option value="">Switch mode…</option>{MODES.filter((m) => m !== known.mode).map((m) => <option key={m} value={m}>{words(m)}</option>)}</select>
            <select aria-label="Advice topic" className="rounded-lg border border-[#D5D3CA] bg-white px-2 py-1.5 text-[13px]" value={topic} onChange={(e) => setTopic(e.target.value)}>{TOPICS.map((t) => <option key={t} value={t}>{words(t)}</option>)}</select>
            <Button disabled={action.busy} onClick={() => void post('consult', { topic }, 'Asked to consult the advisor.')}>Get advice</Button>
          </div>
          <Outcome action={action} />
          <Loaded from={detail}>{(d) => d.recentTools.length === 0 ? <p className="text-[13px] text-[#5B5B5B]">No tool calls yet.</p> : <details className="text-[13px]"><summary className="cursor-pointer">Last {d.recentTools.length} tool calls</summary><ul className="mt-2 max-h-48 overflow-y-auto text-[12px]">{d.recentTools.map((t, i) => <li key={i} className="flex justify-between gap-3 py-0.5"><span>{t.tool}</span><span className="text-[#5B5B5B]">{words(t.state).toLowerCase()} {clock(t.started_at)}</span></li>)}</ul></details>}</Loaded>
        </div>
      </div>
    </Card>
  );
}
