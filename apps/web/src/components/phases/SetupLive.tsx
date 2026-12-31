import React from 'react';
import type { Ingest, Overview } from '../../api/types';
import { useAction } from '../../api/useResource';
import { useProject, useProjectData } from '../../app/ProjectContext';
import { clock } from '../ui/format';
import { Markdown } from '../ui/Markdown';
import { Button, Card, Outcome } from '../ui/kit';
import { Roster } from '../../views/workbench/Roster';
import { useWorkspace } from '../../state/WorkspaceProvider';

const STEPS = [
  { phase: 'preflight', title: 'Check this machine', note: 'Which languages, test tools and models are available.' },
  { phase: 'ingesting', title: 'Read the project', note: 'The repository, your documents and your datasets.' },
  { phase: 'team_forming', title: 'Form the team', note: 'Developers and skills sized to the work. You approve it.' },
  { phase: 'kickoff', title: 'Hold the kickoff', note: 'The team debates the open questions and asks you the ones only you can answer.' },
];
const ORDER = ['initializing', ...STEPS.map((s) => s.phase)];

/** Before the first meeting: what the team was given, and the real preparation as it runs. */
export const SetupLive: React.FC = () => {
  const { api, state } = useProject();
  const { snapshot } = useWorkspace();
  const overview = useProjectData<Overview>('overview');
  const ingest = useProjectData<Ingest>('ingest');
  const action = useAction();
  const project = state.data?.project;
  if (!project) return <p role="status" className="py-16 text-[13px] text-[#5B5B5B]">Loading…</p>;
  const reached = ORDER.indexOf(project.phase);
  const at = reached < 0 ? ORDER.length : reached;
  const started = overview.data?.started ?? at > 0;
  const lines = snapshot.messages.filter((m) => m.kind === 'system').slice(-6);
  const wizard = overview.data?.wizard;
  const files = [...(wizard?.documents ?? []), ...(wizard?.datasets ?? [])];
  return (
    <div className="grid w-full max-w-[1080px] gap-10 px-6 py-10 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div>
        <h1 className="mb-5 text-[26px] font-semibold tracking-tight">{!started ? 'Ready when you are' : project.paused ? 'The run is stopped' : 'The team is getting ready'}</h1>
        <ol className="space-y-1">
          {STEPS.map((s) => {
            const i = ORDER.indexOf(s.phase);
            const status = i < at ? 'done' : i === at && started ? 'now' : 'next';
            return (
              <li key={s.phase} className="flex gap-3 py-2" aria-current={status === 'now' ? 'step' : undefined}>
                <span aria-hidden className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${status === 'done' ? 'bg-[#161616]' : status === 'now' ? `bg-[#E60000] ${project.paused ? '' : 'animate-pulse'}` : 'border-2 border-[#D5D3CA]'}`} />
                <div><p className={`text-[14px] font-medium ${status === 'next' ? 'text-[#5B5B5B]' : ''}`}>{s.title}{status === 'done' && <span className="font-normal text-[#5B5B5B]">, done</span>}</p><p className="text-[13px] text-[#5B5B5B]">{s.phase === 'ingesting' && ingest.data?.report ? `Read ${ingest.data.report.graph?.files ?? 0} source files into ${ingest.data.report.memory?.notes ?? 0} notes.` : s.note}</p></div>
              </li>
            );
          })}
        </ol>
        {started && project.paused && <Button kind="primary" className="mt-5 px-5 py-2.5" disabled={action.busy} onClick={() => void action.run(() => api.post('resume')).then(state.reload)}>Resume</Button>}
        {!started && <Button kind="primary" className="mt-5 px-5 py-2.5" disabled={action.busy} onClick={() => void action.run(() => api.post('start')).then(() => { overview.reload(); state.reload(); })}>Start the team</Button>}
        <div className="mt-3"><Outcome action={action} /></div>
        {project.phase === 'team_forming' && snapshot.agents.length > 1 && <div className="mt-8"><h2 className="mb-3 text-[17px] font-semibold">The proposed team</h2><Roster /></div>}
        {lines.length > 0 && <div className="mt-8"><h2 className="mb-2 text-[14px] font-semibold">So far</h2><ul className="space-y-1 text-[13px]">{lines.map((m) => <li key={m.id} className="flex gap-3"><span className="shrink-0 tabular-nums text-[#5B5B5B]">{m.timestamp}</span><span>{m.text}</span></li>)}</ul></div>}
      </div>
      <Card className="h-fit max-h-[75vh] overflow-y-auto p-5">
        <h2 className="mb-3 text-[14px] font-semibold">What you asked for</h2>
        <Markdown text={project.problemStatement} />
        {wizard?.constraints && <><h3 className="mb-1 mt-4 text-[13px] font-semibold">Constraints</h3><p className="whitespace-pre-wrap text-[13px]">{wizard.constraints}</p></>}
        {files.length > 0 && <><h3 className="mb-1 mt-4 text-[13px] font-semibold">Files</h3><ul className="text-[12px]">{files.map((f) => <li key={f} className="break-all">{f}</li>)}</ul></>}
        <p className="mt-4 text-[12px] text-[#5B5B5B]">Code: <span className="break-all">{project.repoPath}</span>{project.lastActivity ? `. Last change ${clock(project.lastActivity)}` : ''}</p>
      </Card>
    </div>
  );
};
