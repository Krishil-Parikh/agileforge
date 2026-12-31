import React from 'react';
import type { Oversight } from '../../../api/types';
import { useProject, useProjectData } from '../../../app/ProjectContext';
import { usd, when, words } from '../../../components/ui/format';
import { Card, Empty, Loaded, Section, Table, Tag } from '../../../components/ui/kit';

export function OversightSection() {
  const oversight = useProjectData<Oversight>('oversight');
  const { state } = useProject();
  const name = (id: string | null) => state.data?.agents.find((a) => a.id === id)?.displayName ?? id ?? 'AgileForge';
  return (
    <Loaded from={oversight}>
      {(o) => (
        <>
          <Section title="Alerts" note="AgileForge watches the agents for loops, stalls and work outside their task.">
            {o.alerts.length === 0 ? <Empty>Nothing unusual so far.</Empty> : <Table head={['When', 'Who', 'What was noticed', 'Response']}>{[...o.alerts].sort((a, b) => b.at - a.at).slice(0, 100).map((a, i) => <tr key={i}><td className="whitespace-nowrap">{when(a.at)}</td><td>{name(a.agentId)}{a.taskId && <span className="block text-[12px] text-[#5B5B5B]">{a.taskId}</span>}</td><td><Tag tone={a.severity === 'critical' ? 'bad' : a.severity === 'warn' ? 'warn' : 'neutral'}>{words(a.detector)}</Tag> <span className="break-words">{a.message}</span></td><td>{a.action ? words(a.action) : 'Noted'}</td></tr>)}</Table>}
          </Section>
          <Section title="Advice" note={`A stronger model the agents can ask when they are stuck. ${o.usage.calls} of ${o.budget.calls} calls used this sprint, ${usd(o.usage.usd)}.`}>
            {o.calls.length === 0 ? <Empty>No agent has asked for advice.</Empty> : <div className="space-y-4">{[...o.calls].sort((a, b) => b.at - a.at).map((c) => (
              <Card key={c.id}>
                <p className="mb-2 text-[13px]"><span className="font-semibold">{name(c.agentId)}</span> <span className="text-[#5B5B5B]">asked about {c.topic}{c.taskId ? ` on ${c.taskId}` : ''}, {when(c.at)}, answered by {c.model}</span></p>
                <p className="max-w-[85ch] whitespace-pre-wrap text-[13px] leading-relaxed">{c.advice.diagnosis}</p>
                {!!c.advice.recommendedSteps?.length && <><h4 className="mb-1 mt-3 text-[13px] font-semibold">Steps</h4><ol className="list-decimal space-y-1 pl-5 text-[13px]">{c.advice.recommendedSteps.map((s, i) => <li key={i}>{s}</li>)}</ol></>}
                {!!c.advice.risks?.length && <><h4 className="mb-1 mt-3 text-[13px] font-semibold">Risks</h4><ul className="list-disc space-y-1 pl-5 text-[13px]">{c.advice.risks.map((s, i) => <li key={i}>{s}</li>)}</ul></>}
                {c.outcome && <p className="mt-3 text-[13px] text-[#5B5B5B]">Outcome: {c.outcome}</p>}
              </Card>
            ))}</div>}
          </Section>
        </>
      )}
    </Loaded>
  );
}
