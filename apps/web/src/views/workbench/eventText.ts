import type { DaemonEvent } from '../../api/types';
import { words } from '../../components/ui/format';

export type Group = 'story' | 'tools' | 'quality' | 'money' | 'all';
export const GROUPS: { id: Group; label: string }[] = [{ id: 'story', label: 'Story' }, { id: 'tools', label: 'Tools and files' }, { id: 'quality', label: 'Tests' }, { id: 'money', label: 'Model calls' }, { id: 'all', label: 'All' }];

export function groupOf(type: string): Group {
  if (/^(tool|file|shell|lease|memory)\./.test(type)) return 'tools';
  if (/^qa\./.test(type)) return 'quality';
  if (/^(cost|llm|model)\./.test(type)) return 'money';
  if (/^agent\.(text|thinking|turn|status|context|message_)/.test(type)) return 'all';
  return 'story';
}

const text = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** One readable line for an event; the full payload is a click away. */
export function lineOf(e: DaemonEvent): string {
  const p = e.payload;
  const t = (key: string) => text(p[key]);
  switch (e.type) {
    case 'project.phase_changed': return `Moved from ${words(t('from')).toLowerCase()} to ${words(t('to')).toLowerCase()}`;
    case 'task.stage_changed': return `${words(t('from'))} → ${words(t('to')).toLowerCase()}${p.reason ? `: ${t('reason')}` : ''}`;
    case 'tool.started': return `${t('tool')} ${t('argsSummary')}`;
    case 'git.merged': return `Merged ${t('taskId')} (${t('integratedSha').slice(0, 7)})`;
    case 'approval.requested': return `Needs a decision: ${t('title')}`;
    case 'approval.resolved': return `Decision: ${words(t('status')).toLowerCase()}`;
    case 'qa.run_completed': return `Tests on ${t('target')}: ${t('passed')} passed, ${t('failed')} failed`;
    case 'qa.test_result': return `${words(t('status'))}: ${t('testId')}`;
    case 'supervisor.alert': return `${words(t('severity'))}: ${t('message')}`;
  }
  const rest = Object.entries(p).filter(([, v]) => v !== null && v !== '').map(([k, v]) => `${k}: ${text(v)}`).join(', ');
  return `${words(e.type)}${rest ? `, ${rest}` : ''}`.slice(0, 400);
}
