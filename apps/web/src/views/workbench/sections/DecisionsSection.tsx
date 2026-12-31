import React, { useState } from 'react';
import type { ApprovalView } from '../../../api/types';
import { useProject } from '../../../app/ProjectContext';
import { DecisionCard } from '../../../components/common/PendingDecisions';
import { when, words } from '../../../components/ui/format';
import { Empty, Loaded, Section, Tag } from '../../../components/ui/kit';
import { selectOpenQuestions } from '../../../domain/selectors';
import type { WorkspaceMessage } from '../../../domain/types';
import { useWorkspace } from '../../../state/WorkspaceProvider';

/** What the team is waiting for, then everything that was decided. */
export function DecisionsSection({ onAnswer }: { onAnswer: (message: WorkspaceMessage, text: string) => void }) {
  const { snapshot } = useWorkspace();
  const { state } = useProject();
  const open = selectOpenQuestions(snapshot);
  return (
    <>
      <Section title="Waiting for you" note="Work that depends on an answer stops until you give one.">
        {open.length === 0 ? <Empty>Nothing is waiting. The team asks here when it needs you.</Empty> : <div className="grid gap-4 lg:grid-cols-2">{open.map((m) => <DecisionCard key={m.id} message={m} onAnswer={onAnswer} />)}</div>}
      </Section>
      <Section title="Decided">
        <Loaded from={state}>
          {(s) => {
            const past = s.approvals.filter((a) => a.status !== 'pending').sort((a, b) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0));
            return past.length === 0 ? <Empty>No decisions yet.</Empty> : <ul className="divide-y divide-[#EDECE7] border-y border-[#E2E0D9]">{past.map((a) => <Decided key={a.id} approval={a} by={s.agents.find((x) => x.id === a.agentId)?.displayName} />)}</ul>;
          }}
        </Loaded>
      </Section>
    </>
  );
}

function Decided({ approval: a, by }: { approval: ApprovalView; by?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 px-1 py-2.5 text-left text-[13px] hover:bg-[#F4F3EE]">
        <Tag tone={a.status === 'approved' || a.status === 'answered' ? 'good' : a.status === 'rejected' ? 'bad' : 'neutral'}>{words(a.status)}</Tag>
        <span className="min-w-0 flex-1 truncate">{a.title}</span>
        <span className="shrink-0 text-[12px] text-[#5B5B5B]">{by ? `${by}, ` : ''}{a.resolvedAt ? when(a.resolvedAt) : ''}</span>
      </button>
      {open && <pre className="mb-3 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[#F4F3EE] p-3 text-[12px]">{JSON.stringify({ asked: a.payload, answer: a.response }, null, 2)}</pre>}
    </li>
  );
}
