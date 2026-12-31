import React from 'react';
import type { Daemon } from '../../api/daemon';
import type { ProjectSummary } from '../../api/types';
import { useAction, useResource } from '../../api/useResource';
import { projectHref } from '../../app/route';
import { ago, usd, words } from '../../components/ui/format';
import { Button, Loaded, Outcome, Tag, type Tone } from '../../components/ui/kit';

const STEPS = ['initializing', 'preflight', 'ingesting', 'team_forming', 'kickoff', 'docs_draft', 'sme_review', 'sprint_planning', 'sprint_active', 'sprint_review', 'retro', 'verifying', 'completed'];

export function statusOf(p: ProjectSummary): { label: string; tone: Tone } {
  if (p.phase === 'completed') return { label: 'Finished', tone: 'good' };
  if (p.pendingApprovals > 0) return { label: `${p.pendingApprovals} waiting for you`, tone: 'bad' };
  if (p.needsRecovery) return { label: 'Interrupted', tone: 'warn' };
  if (p.paused) return { label: 'Paused', tone: 'neutral' };
  return p.phase === 'initializing' ? { label: 'Not started', tone: 'neutral' } : { label: 'Running', tone: 'live' };
}

export function ProjectsPage({ daemon }: { daemon: Daemon }) {
  const projects = useResource(() => daemon.get<ProjectSummary[]>('/projects'), 'projects', 5000);
  return (
    <>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight">Projects</h1>
          <p className="mt-1 max-w-[60ch] text-[14px] text-[#5B5B5B]">Each project is a team of agents working in its own Git repository. Open one to watch, answer or steer it.</p>
        </div>
        <a href="#/new" className="rounded-lg bg-[#161616] px-4 py-2 text-[13px] font-medium text-white hover:bg-black">New project</a>
      </div>
      <Loaded from={projects}>
        {(list) => list.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#D5D3CA] px-6 py-16 text-center">
            <p className="text-[16px] font-semibold">No projects yet</p>
            <p className="mx-auto mt-1 max-w-[46ch] text-[13px] text-[#5B5B5B]">Describe a problem and pick a repository, or start from an empty one. The team plans, builds and tests it, and asks you when it needs a decision.</p>
          </div>
        ) : (
          <ul className="divide-y divide-[#EDECE7] border-y border-[#E2E0D9]">
            {[...list].sort((a, b) => b.lastActivity - a.lastActivity).map((p) => <ProjectRow key={p.id} project={p} daemon={daemon} onChanged={projects.reload} />)}
          </ul>
        )}
      </Loaded>
    </>
  );
}

function ProjectRow({ project: p, daemon, onChanged }: { project: ProjectSummary; daemon: Daemon; onChanged: () => void }) {
  const action = useAction();
  const status = statusOf(p);
  const step = Math.max(0, STEPS.indexOf(p.phase));
  const call = (verb: 'pause' | 'resume') => void action.run(() => daemon.project(p.id).post(verb)).then(onChanged);
  return (
    <li className="py-4">
      <div className="grid grid-cols-1 items-center gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,1fr)_200px_110px_90px]">
        <div className="min-w-0">
          <a href={projectHref(p.id)} className="block truncate text-[16px] font-semibold tracking-tight hover:underline">{p.name}</a>
          <p className="truncate text-[12.5px] text-[#5B5B5B]">{p.needsRecovery && p.recoverySummary ? p.recoverySummary : `Last activity ${ago(p.lastActivity)}`}</p>
        </div>
        <div>
          <div className="mb-1.5 flex items-center gap-2 text-[12.5px]"><Tag tone={status.tone}>{status.label}</Tag><span className="truncate text-[#5B5B5B]">{words(p.phase)}</span></div>
          <div className="h-1 overflow-hidden rounded-full bg-[#EAE9E2]" title={`Stage ${step + 1} of ${STEPS.length}`}><div className="h-full bg-[#161616]" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} /></div>
        </div>
        <p className="text-[12.5px] tabular-nums text-[#5B5B5B]">{usd(p.spentUsd)} of {usd(p.budgetUsd)}</p>
        <div className="sm:text-right">
          {p.phase !== 'completed' && p.phase !== 'initializing' && (p.paused
            ? <Button disabled={action.busy} onClick={() => call('resume')}>Resume</Button>
            : <Button disabled={action.busy} onClick={() => call('pause')}>Pause</Button>)}
        </div>
      </div>
      {action.error && <div className="mt-2"><Outcome action={action} /></div>}
    </li>
  );
}
