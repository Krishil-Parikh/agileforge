import React from 'react';
import { useProject } from '../../app/ProjectContext';
import { projectHref, useRoute } from '../../app/route';
import type { WorkspaceMessage } from '../../domain/types';
import { useAnswer } from '../../state/useAnswer';
import { ActivitySection } from './sections/ActivitySection';
import { BoardSection } from './sections/BoardSection';
import { CodeSection } from './sections/CodeSection';
import { CostsSection } from './sections/CostsSection';
import { DecisionsSection } from './sections/DecisionsSection';
import { DocumentsSection } from './sections/DocumentsSection';
import { KnowledgeSection } from './sections/KnowledgeSection';
import { LogsSection } from './sections/LogsSection';
import { OversightSection } from './sections/OversightSection';
import { QualitySection } from './sections/QualitySection';
import { TeamSection } from './sections/TeamSection';
import { TimelineSection } from './sections/TimelineSection';

interface SectionProps { item: string; onAnswer: (message: WorkspaceMessage, text: string) => void }

export const SECTIONS: { id: string; label: string; Component: React.ComponentType<SectionProps> }[] = [
  { id: 'board', label: 'Board', Component: BoardSection },
  { id: 'decisions', label: 'Decisions', Component: DecisionsSection },
  { id: 'documents', label: 'Documents', Component: DocumentsSection },
  { id: 'team', label: 'Team', Component: TeamSection },
  { id: 'code', label: 'Code', Component: CodeSection },
  { id: 'quality', label: 'Quality', Component: QualitySection },
  { id: 'activity', label: 'Activity', Component: ActivitySection },
  { id: 'memory', label: 'Memory', Component: KnowledgeSection },
  { id: 'oversight', label: 'Oversight', Component: OversightSection },
  { id: 'costs', label: 'Costs', Component: CostsSection },
  { id: 'timeline', label: 'Timeline', Component: TimelineSection },
  { id: 'logs', label: 'Logs', Component: LogsSection },
];

/** Every part of the project, one page each. */
export function WorkbenchView() {
  const { api, state } = useProject();
  const route = useRoute();
  const answer = useAnswer();
  const section = route.page === 'project' ? route.section : '';
  const active = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  const waiting = state.data?.project.pendingApprovals ?? 0;
  return (
    <div className="mx-auto grid max-w-[1440px] gap-8 px-6 py-6 md:grid-cols-[150px_minmax(0,1fr)]">
      <nav aria-label="Workbench" className="flex gap-1 overflow-x-auto md:sticky md:top-16 md:block md:self-start">
        {SECTIONS.map((s) => (
          <a key={s.id} href={projectHref(api.id, 'workbench', s.id)} aria-current={s === active ? 'page' : undefined} className={`flex shrink-0 items-center justify-between rounded-md px-3 py-1.5 text-[13.5px] ${s === active ? 'bg-[#161616] font-medium text-white' : 'text-[#5B5B5B] hover:bg-[#F4F3EE] hover:text-[#161616]'}`}>
            {s.label}{s.id === 'decisions' && waiting > 0 && <span className="ml-2 rounded-full bg-[#E60000] px-1.5 text-[11px] font-semibold text-white">{waiting}</span>}
          </a>
        ))}
      </nav>
      <main className="min-w-0"><active.Component key={active.id} item={route.page === 'project' ? route.item : ''} onAnswer={answer} /></main>
    </div>
  );
}
