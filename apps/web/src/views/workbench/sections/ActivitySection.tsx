import React, { useEffect, useRef, useState } from 'react';
import type { DaemonEvent } from '../../../api/types';
import { useProject } from '../../../app/ProjectContext';
import { clock, words } from '../../../components/ui/format';
import { Button, Choice, Empty, Problem, Section, Tag } from '../../../components/ui/kit';
import { groupOf, GROUPS, lineOf, type Group } from '../eventText';

const KEEP = 1500;

/** The project's own event log, newest first, following along as it grows. */
export function ActivitySection() {
  const { api, state } = useProject();
  const [events, setEvents] = useState<DaemonEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [group, setGroup] = useState<Group>('story');
  const [agent, setAgent] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [shown, setShown] = useState(120);
  const after = useRef<number | null>(null);
  const lastSeq = state.data?.lastSeq;

  useEffect(() => {
    if (lastSeq === undefined) return;
    let active = true;
    let busy = false;
    after.current ??= Math.max(0, lastSeq - 4000);
    const poll = async () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      try {
        const next = await api.get<DaemonEvent[]>(`events?after=${after.current}&limit=5000`);
        if (!active) return;
        setError(null);
        setLoaded(true);
        if (next.length) {
          after.current = next[next.length - 1].seq;
          setEvents((previous) => [...previous, ...next.filter((e) => e.type !== 'agent.text_delta')].slice(-KEEP));
        }
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        busy = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 2000);
    return () => { active = false; clearInterval(timer); };
  }, [api, lastSeq === undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = events.filter((e) => (group === 'all' || groupOf(e.type) === group) && (!agent || e.agentId === agent)).reverse();
  return (
    <Section title="Activity" note="Everything that happens, as it happens.">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Choice label="Kind of event" value={group} options={GROUPS} onChange={setGroup} />
        <select aria-label="Agent" className="rounded-lg border border-[#D5D3CA] bg-white px-2 py-1.5 text-[13px]" value={agent} onChange={(e) => setAgent(e.target.value)}>
          <option value="">Everyone</option>{state.data?.agents.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
        </select>
      </div>
      {error && <Problem>{error}</Problem>}
      {rows.length === 0 && !loaded ? !error && <p role="status" className="py-6 text-[13px] text-[#5B5B5B]">Loading…</p> : rows.length === 0 ? <Empty>Nothing of this kind has happened yet.</Empty> : (
        <ol className="divide-y divide-[#EDECE7] border-y border-[#E2E0D9] text-[13px]">
          {rows.slice(0, shown).map((e) => (
            <li key={e.seq}>
              <button type="button" aria-expanded={open === e.seq} onClick={() => setOpen(open === e.seq ? null : e.seq)} className="grid w-full grid-cols-[72px_110px_minmax(0,1fr)] items-baseline gap-3 px-1 py-1.5 text-left hover:bg-[#F4F3EE]">
                <span className="text-[12px] tabular-nums text-[#5B5B5B]">{clock(e.ts)}</span>
                <span className="truncate text-[12px] text-[#5B5B5B]">{state.data?.agents.find((a) => a.id === e.agentId)?.displayName ?? e.agentId ?? 'AgileForge'}</span>
                <span className="truncate">{lineOf(e)}{e.taskId && <> <Tag>{e.taskId}</Tag></>}</span>
              </button>
              {open === e.seq && <pre className="mb-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[#F4F3EE] p-3 text-[12px]">{words(e.type)}{'\n'}{JSON.stringify(e.payload, null, 2)}</pre>}
            </li>
          ))}
        </ol>
      )}
      {rows.length > shown && <Button className="mt-3" onClick={() => setShown((n) => n + 200)}>Show older</Button>}
    </Section>
  );
}
