import React from 'react';
import type { Seat, Team } from '../../api/types';
import { useAction } from '../../api/useResource';
import { useProject, useProjectData } from '../../app/ProjectContext';
import { words } from '../../components/ui/format';
import { Button, Loaded, Outcome, Table } from '../../components/ui/kit';

const LANES = ['fullstack', 'frontend', 'backend', 'data', 'infra'];
const PROFILES = ['dev', 'architect', 'cheap', 'utility', 'advisor', 'judge'];
const select = 'rounded-md border border-[#D5D3CA] bg-white px-2 py-1 text-[13px]';

/** The proposed team: change it until it is approved, then it is fixed. */
export function Roster() {
  const { api, state } = useProject();
  const team = useProjectData<Team>('team');
  const action = useAction();
  const post = (body: Record<string, unknown>, done?: string) => void action.run(() => api.post('team', body), done).then(() => { team.reload(); state.reload(); });
  const forming = state.data?.project.phase === 'team_forming';
  return (
    <Loaded from={team}>
      {(t) => {
        const editable = !t.approved && !action.busy;
        const cell = (s: Seat, field: 'lane' | 'modelProfile', options: string[]) => (editable && (field === 'modelProfile' || s.role === 'developer')
          ? <select aria-label={`${field === 'lane' ? 'Area' : 'Model'} of ${s.displayName}`} className={select} value={s[field] ?? ''} onChange={(e) => post({ action: 'set_seat', id: s.id, [field]: e.target.value })}>{[...new Set([s[field] ?? '', ...options])].map((o) => <option key={o} value={o}>{o ? words(o) : 'None'}</option>)}</select>
          : s[field] ? words(s[field]) : 'All');
        return (
          <div className="space-y-3">
            <Table head={['Seat', 'Role', 'Area', 'Model', 'Skills']}>{t.roster.seats.map((s) => <tr key={s.id}><td className="font-medium">{s.displayName}</td><td>{words(s.role)}</td><td>{cell(s, 'lane', LANES)}</td><td>{cell(s, 'modelProfile', PROFILES)}</td><td className="text-[12px] text-[#5B5B5B]">{s.skills.join(', ') || 'None'}</td></tr>)}</Table>
            {t.complexity && <p className="text-[13px] text-[#5B5B5B]">Sized for a complexity of {t.complexity.score} out of 10: {Object.entries(t.complexity.parts).filter(([, p]) => p.points > 0).map(([k, p]) => `${k} (${p.value})`).join(', ')}.{t.roster.couplingNote ? ` ${t.roster.couplingNote}` : ''}</p>}
            {!t.approved && <div className="flex flex-wrap gap-2"><Button disabled={!editable || t.roster.developers >= 4} onClick={() => post({ action: 'add_developer' })}>Add a developer</Button><Button disabled={!editable || t.roster.developers <= 1} onClick={() => post({ action: 'remove_developer' })}>Remove a developer</Button><Button kind="primary" disabled={!editable} onClick={() => post({ action: 'approve' }, 'Team approved.')}>Approve this team</Button></div>}
            {t.approved && forming && <Button disabled={action.busy} onClick={() => post({ action: 'unapprove' })}>Change the team</Button>}
            <Outcome action={action} />
          </div>
        );
      }}
    </Loaded>
  );
}
