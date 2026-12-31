import React from 'react';
import type { DaemonEvent, Verification } from '../../../api/types';
import { useAction, useResource } from '../../../api/useResource';
import { useProject, useProjectData } from '../../../app/ProjectContext';
import { projectHref } from '../../../app/route';
import { Markdown } from '../../../components/ui/Markdown';
import { when, words } from '../../../components/ui/format';
import { Button, Card, Empty, Loaded, Outcome, Section, Table, Tag, type Tone } from '../../../components/ui/kit';

const TONE: Record<string, Tone> = { met: 'good', passing: 'good', verified: 'good', failing: 'bad', failed: 'bad', untested: 'warn', unimplemented: 'neutral' };

export function QualitySection() {
  const { api, tick } = useProject();
  const verification = useProjectData<Verification>('verification');
  const events = useResource(() => api.get<DaemonEvent[]>('events?after=0&limit=50000').then((all) => all.filter((e) => e.type === 'qa.run_completed' || (e.type === 'qa.test_result' && e.payload.status !== 'passed'))), `qa:${tick}`);
  const qa = useAction();
  const verify = useAction();
  const runs = (events.data ?? []).filter((e) => e.type === 'qa.run_completed').reverse();
  const failures = (events.data ?? []).filter((e) => e.type === 'qa.test_result' && e.payload.runId === runs[0]?.payload.runId);
  return (
    <>
      <Section title="Tests" note="Runs of the project's own tests on the integrated code." actions={<Button kind="primary" disabled={qa.busy} onClick={() => void qa.run(() => api.post('qa/run')).then(events.reload)}>{qa.busy ? 'Running the tests…' : 'Run the tests now'}</Button>}>
        <Outcome action={qa} />
        {runs.length === 0 ? <Empty>No test run yet.</Empty> : (
          <Table head={['When', 'What was tested', 'Result', 'Took']}>
            {runs.slice(0, 20).map((r) => { const p = r.payload as { target?: string; passed: number; failed: number; durationMs: number }; return <tr key={r.seq}><td className="whitespace-nowrap">{when(r.ts)}</td><td>{p.target}</td><td><Tag tone={p.failed ? 'bad' : p.passed ? 'good' : 'warn'}>{p.passed + p.failed === 0 ? 'No tests ran' : `${p.passed} passed, ${p.failed} failed`}</Tag></td><td>{(p.durationMs / 1000).toFixed(1)} s</td></tr>; })}
          </Table>
        )}
        {failures.length > 0 && <Card className="mt-3"><h3 className="mb-2 text-[14px] font-semibold">Not passing in the latest run</h3><ul className="space-y-2 text-[13px]">{failures.map((f) => <li key={f.seq}><code className="text-[12px]">{String(f.payload.testId)}</code> <Tag tone="bad">{words(String(f.payload.status))}</Tag>{f.payload.message ? <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[#F4F3EE] p-2 text-[12px]">{String(f.payload.message)}</pre> : null}</li>)}</ul></Card>}
      </Section>
      <Section title="Requirements" note="Each requirement traced to the tasks, commits and tests that cover it." actions={<Button disabled={verify.busy} onClick={() => void verify.run(() => api.post('verify'), 'Verification finished.').then(verification.reload)}>{verify.busy ? 'Verifying…' : 'Verify now'}</Button>}>
        <Outcome action={verify} />
        <Loaded from={verification}>
          {(v) => (
            <>
              {v.verification && <p className="mb-3 text-[13px]"><Tag tone={v.verification.allMet ? 'good' : 'bad'}>{v.verification.allMet ? 'Every requirement is met' : `${v.verification.gaps.length} gap${v.verification.gaps.length === 1 ? '' : 's'}`}</Tag> <span className="text-[#5B5B5B]">checked {when(v.verification.at)}</span></p>}
              {v.rtm.length === 0 ? <Empty>Requirements appear once the documents are written.</Empty> : (
                <Table head={['Requirement', 'State', 'Tasks', 'Commits', 'Tests']}>
                  {v.rtm.map((r) => <tr key={r.req}><td className="font-medium">{r.req}</td><td><Tag tone={TONE[r.status] ?? 'neutral'}>{words(r.status)}</Tag></td><td>{r.tasks.map((t) => <a key={t} className="mr-2 underline" href={projectHref(api.id, 'workbench', 'board', t)}>{t}</a>)}</td><td className="text-[12px]">{r.commits.map((c) => <div key={c.sha} title={c.subject}>{c.sha.slice(0, 7)}</div>)}</td><td className="text-[12px]">{r.testFiles.map((f) => <div key={f}>{f}</div>)}</td></tr>)}
                </Table>
              )}
              {!!v.reviewFlags?.length && <><h3 className="mb-2 mt-6 text-[14px] font-semibold">Changed files outside their task</h3><Table head={['Task', 'Files']}>{v.reviewFlags.map((f, i) => <tr key={i}><td>{f.taskId}</td><td className="text-[12px]">{f.files.join(', ')}</td></tr>)}</Table></>}
              {v.report && <Card className="mt-6 p-6"><Markdown text={v.report} /></Card>}
            </>
          )}
        </Loaded>
      </Section>
    </>
  );
}
