import React, { useState } from 'react';
import type { BacklogItem, Overview, ProjectState, TaskView } from '../../../api/types';
import { useAction } from '../../../api/useResource';
import { useProject, useProjectData } from '../../../app/ProjectContext';
import { navigate, projectHref } from '../../../app/route';
import { words } from '../../../components/ui/format';
import { Button, Card, Loaded, Outcome, Section, Tag } from '../../../components/ui/kit';

export const COLUMNS: { title: string; stages: string[] }[] = [
  { title: 'Backlog', stages: [] },
  { title: 'Queued', stages: ['working_queued'] },
  { title: 'In progress', stages: ['working'] },
  { title: 'Needs you', stages: ['needs_human_answer', 'needs_human_review', 'blocked'] },
  { title: 'Testing and merging', stages: ['merging', 'qa_testing'] },
  { title: 'Done', stages: ['done', 'canceled'] },
];

export function columnOf(task: TaskView): number {
  const at = COLUMNS.findIndex((c) => c.stages.includes(task.stage));
  if (at < 0 || (!task.sprintId && at < 2)) return 0;
  return at;
}

export function BoardSection({ item }: { item: string }) {
  const { api, state } = useProject();
  const overview = useProjectData<Overview>('overview');
  const [sprint, setSprint] = useState('');
  const standup = useAction();
  const open = (id: string) => navigate(projectHref(api.id, 'workbench', 'board', id));
  return (
    <Section
      title="Board"
      note={state.data?.project.sprint ? state.data.project.sprint.goal : 'Tasks appear once the documents are approved.'}
      actions={<><Button disabled={standup.busy || state.data?.project.phase !== 'sprint_active'} onClick={() => void standup.run(() => api.post('standup'), 'The team holds a standup at its next pause.')}>Hold a standup now</Button></>}
    >
      <Outcome action={standup} />
      <Loaded from={state}>
        {(s) => {
          const selected = s.tasks.find((t) => t.id === item);
          const tasks = s.tasks.filter((t) => !sprint || t.sprintId === sprint);
          const later = sprint ? [] : (overview.data?.backlog ?? []).filter((b) => !b.scheduled);
          return (
            <>
              <div className="mb-4 flex flex-wrap gap-2">
                <button type="button" aria-pressed={!sprint} onClick={() => setSprint('')} className={`rounded-lg border px-3 py-1.5 text-[13px] ${sprint ? 'border-[#E2E0D9] text-[#5B5B5B]' : 'border-[#161616] font-medium'}`}>All tasks</button>
                {overview.data?.sprints.map((sp) => <button key={sp.id} type="button" aria-pressed={sprint === sp.id} title={sp.goal} onClick={() => setSprint(sp.id)} className={`rounded-lg border px-3 py-1.5 text-[13px] ${sprint === sp.id ? 'border-[#161616] font-medium' : 'border-[#E2E0D9] text-[#5B5B5B]'}`}>Sprint {sp.number}, {sp.done} of {sp.tasks} done</button>)}
              </div>
              {overview.data?.sprintPlan && s.project.phase === 'sprint_planning' && <PlanEditor plan={overview.data.sprintPlan} backlog={overview.data.backlog ?? []} onChanged={() => { overview.reload(); state.reload(); }} />}
              <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
                {COLUMNS.map((column, i) => {
                  const here = tasks.filter((t) => columnOf(t) === i);
                  return (
                    <div key={column.title} className="min-w-0 rounded-xl bg-[#F4F3EE] p-2">
                      <h3 className="flex justify-between px-1 pb-2 pt-1 text-[12.5px] font-medium text-[#5B5B5B]"><span>{column.title}</span><span className="tabular-nums">{here.length + (i === 0 ? later.length : 0)}</span></h3>
                      <div className="space-y-2">
                        {here.map((t) => (
                          <button key={t.id} type="button" onClick={() => open(t.id)} className={`block w-full rounded-lg border bg-white p-2.5 text-left hover:border-[#161616] ${t.id === item ? 'border-[#161616]' : 'border-[#E2E0D9]'}`}>
                            <span className="flex items-center justify-between gap-1 text-[12px] text-[#5B5B5B]"><span>{t.id}</span>{t.stage === 'canceled' ? <Tag>Canceled</Tag> : t.stage === 'blocked' ? <Tag tone="bad">Blocked</Tag> : t.attempts > 1 ? <span>{t.attempts} attempts</span> : null}</span>
                            <span className="mt-1 line-clamp-3 text-[13px] font-medium leading-snug">{t.title}</span>
                            <span className="mt-1.5 block truncate text-[12px] text-[#5B5B5B]">{s.agents.find((a) => a.id === t.assignedAgentId)?.displayName ?? 'Nobody yet'}</span>
                          </button>
                        ))}
                        {i === 0 && later.map((b) => (
                          <div key={b.id} className="rounded-lg border border-dashed border-[#D5D3CA] p-2.5">
                            <span className="text-[12px] text-[#5B5B5B]">{b.id}, size {b.estimate}</span>
                            <span className="mt-1 line-clamp-3 text-[13px] font-medium leading-snug">{b.title}</span>
                            <span className="mt-1.5 block truncate text-[12px] text-[#5B5B5B]">{b.dependsOn.length ? `After ${b.dependsOn.join(', ')}` : words(b.lane)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              {selected && <TaskPanel key={selected.id} task={selected} state={s} onClose={() => open('')} onChanged={state.reload} />}
            </>
          );
        }}
      </Loaded>
    </Section>
  );
}

function PlanEditor({ plan, backlog, onChanged }: { plan: NonNullable<Overview['sprintPlan']>; backlog: BacklogItem[]; onChanged: () => void }) {
  const { api } = useProject();
  const action = useAction();
  const change = (verb: 'add' | 'remove', taskId: string) => void action.run(() => api.post('plan', { action: verb, taskId })).then(onChanged);
  const waiting = backlog.filter((t) => !t.scheduled && !plan.taskIds.includes(t.id));
  return (
    <Card className="mb-4">
      <h3 className="text-[14px] font-semibold">Plan for the next sprint</h3>
      <p className="mb-2 text-[13px] text-[#5B5B5B]">{plan.points} points of {plan.capacity} the team can take. Add or remove tasks before you approve it.</p>
      <ul className="space-y-1 text-[13px]">
        {plan.taskIds.map((id) => <li key={id} className="flex items-center gap-2"><Button disabled={action.busy} onClick={() => change('remove', id)}>Remove</Button><span>{id} {backlog.find((t) => t.id === id)?.title}</span></li>)}
        {waiting.map((t) => <li key={t.id} className="flex items-center gap-2 text-[#5B5B5B]"><Button disabled={action.busy} onClick={() => change('add', t.id)}>Add</Button><span>{t.id} {t.title}</span></li>)}
      </ul>
      <Outcome action={action} />
    </Card>
  );
}

function List({ title, items }: { title: string; items?: string[] }) {
  if (!items?.length) return null;
  return <div><h4 className="mb-1 text-[13px] font-semibold">{title}</h4><ul className="list-disc space-y-1 pl-5 text-[13px] text-[#3B3B3B]">{items.map((x, i) => <li key={i} className="break-words">{x}</li>)}</ul></div>;
}

function TaskPanel({ task: t, state, onClose, onChanged }: { task: TaskView; state: ProjectState; onClose: () => void; onChanged: () => void }) {
  const { api } = useProject();
  const action = useAction();
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const over = t.stage === 'done' || t.stage === 'canceled';
  const call = (verb: string, body: unknown, done: string) => void action.run(() => api.post(`tasks/${t.id}/${verb}`, body), done).then(onChanged);
  return (
    <aside aria-label={`Task ${t.id}`} className="fixed bottom-0 right-0 top-11 z-50 w-[min(520px,100vw)] overflow-y-auto border-l border-[#D5D3CA] bg-white p-5 shadow-2xl">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div><p className="text-[12.5px] text-[#5B5B5B]">{t.id}, {words(t.stage).toLowerCase()}</p><h3 className="text-[17px] font-semibold leading-snug">{t.title}</h3></div>
        <Button onClick={onClose}>Close</Button>
      </div>
      <dl className="mb-5 grid grid-cols-[120px_1fr] gap-y-1 text-[13px] [&_dt]:text-[#5B5B5B]">
        <dt>Working on it</dt><dd>{state.agents.find((a) => a.id === t.assignedAgentId)?.displayName ?? 'Nobody yet'}</dd>
        <dt>Requirements</dt><dd>{t.spec.req_ids?.join(', ') || 'None named'}</dd>
        <dt>Size</dt><dd>{t.spec.estimate ?? 'Not estimated'}</dd>
        <dt>Attempts</dt><dd>{t.attempts}</dd>
        {t.branch && <><dt>Branch</dt><dd><code className="text-[12px]">{t.branch}</code></dd></>}
        {t.mergeSha && <><dt>Merged as</dt><dd><a className="underline" href={projectHref(api.id, 'workbench', 'code', t.id)}>{t.mergeSha.slice(0, 7)}, see the changes</a></dd></>}
        <dt>Depends on</dt><dd>{t.dependsOn.length ? t.dependsOn.map((d) => <a key={d} className="mr-2 underline" href={projectHref(api.id, 'workbench', 'board', d)}>{d}</a>) : 'Nothing'}</dd>
      </dl>
      <div className="space-y-4"><List title="Done when" items={t.spec.acceptance} /><List title="Agreed interfaces" items={t.spec.contracts} /><List title="May change" items={t.spec.allowed_paths} /></div>
      {!over && (
        <div className="mt-6 space-y-3 border-t border-[#E2E0D9] pt-4">
          <div className="flex gap-2">
            <select aria-label="Give this task to" className="flex-1 rounded-lg border border-[#D5D3CA] px-2 text-[13px]" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Give this task to…</option>{state.agents.filter((a) => ['developer', 'qa'].includes(a.role) && a.id !== t.assignedAgentId).map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}</select>
            <Button disabled={!to || action.busy} onClick={() => call('reassign', { agentId: to }, 'Reassigned.')}>Reassign</Button>
          </div>
          <Button disabled={action.busy} onClick={() => call('retry', {}, 'Queued again with a fresh start.')}>Start it over</Button>
          <div className="flex gap-2"><input aria-label="Why cancel" placeholder="Why cancel it?" className="flex-1 rounded-lg border border-[#D5D3CA] px-3 text-[13px]" value={reason} onChange={(e) => setReason(e.target.value)} /><Button kind="danger" disabled={action.busy || !reason.trim()} onClick={() => call('cancel', { reason: reason.trim() }, 'Canceled.')}>Cancel task</Button></div>
          <Outcome action={action} />
        </div>
      )}
    </aside>
  );
}
