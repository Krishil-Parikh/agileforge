import React from 'react';
import { useAction } from '../api/useResource';
import { usd, words } from '../components/ui/format';
import { useWorkspace } from '../state/WorkspaceProvider';
import { useProjectOrNull } from './ProjectContext';

/** Left of the view switcher: where you are. */
export function LiveHeaderLeft() {
  const project = useProjectOrNull();
  if (!project) return null;
  const p = project.state.data?.project;
  return (
    <div className="absolute left-4 flex max-w-[30vw] items-center gap-2 text-[13px]">
      <a href="#/" className="flex items-center gap-1.5 font-medium text-[#5B5B5B] hover:text-[#161616]"><span aria-hidden className="text-[#E60000]">◆</span>Projects</a>
      {p && <><span aria-hidden className="text-[#C9C6BC]">/</span><span className="truncate font-semibold text-[#161616]" title={p.name}>{p.name}</span></>}
    </div>
  );
}

/** Right of the switcher: what the team is doing, what it costs, and the brake. */
export function LiveHeaderRight({ onPalette }: { onPalette: () => void }) {
  const project = useProjectOrNull();
  const { streamHealth } = useWorkspace();
  const action = useAction();
  if (!project) return null;
  const p = project.state.data?.project;
  const running = p && !p.paused && !['completed', 'initializing'].includes(p.phase);
  const toggle = () => void action.run(() => project.api.post(p?.paused ? 'resume' : 'pause')).then(project.state.reload);
  return (
    <div className="absolute right-4 flex items-center gap-3 text-[12.5px] text-[#5B5B5B]">
      {p && (
        <span className="hidden items-center gap-1.5 lg:flex" title={action.error ?? undefined}>
          <span aria-hidden className={`h-2 w-2 rounded-full ${streamHealth === 'disconnected' ? 'bg-[#B27000]' : running ? 'bg-[#E60000]' : 'bg-[#8E8E8E]'}`} />
          {action.error ?? (streamHealth === 'disconnected' ? 'Not connected' : p.paused && p.phase !== 'completed' ? 'Paused' : words(p.phase))}
        </span>
      )}
      {p && <a href={`#/p/${encodeURIComponent(p.id)}/workbench/costs`} className="hidden tabular-nums hover:text-[#161616] xl:inline">{usd(p.spentUsd)} of {usd(p.budgetUsd)}</a>}
      {p && !['completed', 'initializing'].includes(p.phase) && <button type="button" disabled={action.busy} onClick={toggle} className="rounded-md border border-[#D5D3CA] px-2 py-1 font-medium text-[#161616] hover:bg-[#F4F3EE] disabled:opacity-50">{p.paused ? 'Resume' : 'Pause'}</button>}
      <button type="button" onClick={onPalette} aria-label="Open the command palette" className="rounded-md border border-[#D5D3CA] px-2 py-1 font-medium text-[#161616] hover:bg-[#F4F3EE]">Ctrl K</button>
    </div>
  );
}
