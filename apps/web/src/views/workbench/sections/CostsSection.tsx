import React, { useEffect, useState } from 'react';
import type { CostRow, Costs } from '../../../api/types';
import { useAction } from '../../../api/useResource';
import { useProject, useProjectData } from '../../../app/ProjectContext';
import { count, usd } from '../../../components/ui/format';
import { Button, Choice, Empty, Field, inputClass, Loaded, Outcome, Section, Table } from '../../../components/ui/kit';

const BY = [{ id: 'agent', label: 'Agent' }, { id: 'model', label: 'Model' }, { id: 'task', label: 'Task' }, { id: 'sprint', label: 'Sprint' }] as const;
type By = (typeof BY)[number]['id'];

export function CostsSection() {
  const { api } = useProject();
  const [by, setBy] = useState<By>('agent');
  const costs = useProjectData<Costs>(`costs?by=${by}`);
  return (
    <Loaded from={costs}>
      {(c) => (
        <>
          <Section title="Costs" note={`${c.total.calls.toLocaleString()} model calls, ${count(c.total.inputTokens)} tokens read (${count(c.total.cachedInputTokens)} from cache), ${count(c.total.outputTokens)} written.`}>
            <Budget costs={c} onChanged={costs.reload} />
          </Section>
          <Section title="Where it went" actions={<><Choice label="Group by" value={by} options={BY} onChange={setBy} /><a className="text-[13px] font-medium underline" href={api.url(`costs.csv?by=${by}`)} download>Download CSV</a></>}>
            {c.rows.length === 0 ? <Empty>No model calls yet.</Empty> : <Breakdown rows={c.rows} />}
          </Section>
          {c.fallbacks.length > 0 && <Section title="Switched models" note="When a model failed or was busy, the next one in the chain took over."><Table head={['From', 'To', 'Times', 'Last reason']}>{c.fallbacks.map((f, i) => <tr key={i}><td>{f.from}</td><td>{f.to}</td><td>{f.count}</td><td className="max-w-96 text-[12px] text-[#5B5B5B]"><span className="line-clamp-2" title={f.lastReason}>{f.lastReason}</span></td></tr>)}</Table></Section>}
        </>
      )}
    </Loaded>
  );
}

function Meter({ label, spent, limit }: { label: string; spent: number; limit: number }) {
  const share = limit > 0 ? Math.min(1, spent / limit) : 0;
  return (
    <div>
      <p className="mb-1 flex justify-between text-[13px]"><span>{label}</span><span className="tabular-nums">{usd(spent)} of {usd(limit)}{share >= 0.8 ? ', nearly spent' : ''}</span></p>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={spent} className="h-2 overflow-hidden rounded-full bg-[#EAE9E2]"><div className={`h-full rounded-full ${share >= 0.8 ? 'bg-[#E60000]' : 'bg-[#161616]'}`} style={{ width: `${share * 100}%` }} /></div>
    </div>
  );
}

function Budget({ costs, onChanged }: { costs: Costs; onChanged: () => void }) {
  const { api, state } = useProject();
  const b = costs.budgets;
  const action = useAction();
  const stored = [b.project_usd, b.per_sprint_usd, b.advisor_calls_per_sprint].join();
  const [draft, setDraft] = useState(stored.split(','));
  useEffect(() => setDraft(stored.split(',')), [stored]);
  const valid = draft.every((v) => v.trim() !== '' && Number(v) >= 0) && Number(draft[0]) > 0;
  const labels = ['Project, USD', 'Each sprint, USD', 'Advisor calls a sprint'];
  return (
    <div className="grid gap-8 md:grid-cols-2">
      <div className="space-y-4"><Meter label="Project" spent={b.spentProjectUsd} limit={b.project_usd} /><Meter label="This sprint" spent={b.spentSprintUsd} limit={b.per_sprint_usd} /></div>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void action.run(() => api.post('budget', { project_usd: Number(draft[0]), per_sprint_usd: Number(draft[1]), advisor_calls_per_sprint: Number(draft[2]) }), 'Budget saved.').then(() => { onChanged(); state.reload(); }); }}>
        <div className="grid grid-cols-3 gap-3">{labels.map((label, i) => <Field key={label} label={label}><input inputMode="decimal" className={inputClass} value={draft[i] ?? ''} onChange={(e) => setDraft(draft.map((v, n) => (n === i ? e.target.value : v)))} /></Field>)}</div>
        <Button type="submit" disabled={action.busy || !valid || draft.join() === stored}>Save budget</Button>
        <Outcome action={action} />
      </form>
    </div>
  );
}

/** One measure at a time: money when any was spent, tokens on free models. The bar is the size, the row holds every number. */
function Breakdown({ rows }: { rows: CostRow[] }) {
  const paid = rows.some((r) => r.costUsd > 0);
  const size = (r: CostRow) => (paid ? r.costUsd : r.inputTokens + r.outputTokens);
  const most = Math.max(...rows.map(size), 1e-9);
  return (
    <Table head={['', paid ? 'Cost' : 'Tokens', 'Calls', 'Tokens in', 'Tokens out']}>
      {[...rows].sort((a, b) => size(b) - size(a)).map((r) => (
        <tr key={r.key} className="tabular-nums">
          <td className="max-w-64 truncate font-medium" title={r.key}>{r.key}</td>
          <td className="w-[38%]"><div className="flex items-center gap-2"><div className="h-2.5 flex-1"><div className="h-full rounded-r bg-[#161616]" style={{ width: `${Math.max(size(r) > 0 ? 1 : 0, (size(r) / most) * 100)}%` }} title={`${r.key}: ${paid ? usd(r.costUsd) : count(size(r))}`} /></div><span className="w-16 text-right">{paid ? usd(r.costUsd) : count(size(r))}</span></div></td>
          <td>{r.calls.toLocaleString()}</td><td>{count(r.inputTokens)}</td><td>{count(r.outputTokens)}</td>
        </tr>
      ))}
    </Table>
  );
}
