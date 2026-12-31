import React, { useState } from 'react';
import type { Checkpoint } from '../../../api/types';
import { useAction, useResource } from '../../../api/useResource';
import { useProject, useProjectData } from '../../../app/ProjectContext';
import { when, words } from '../../../components/ui/format';
import { Button, Card, Empty, Field, inputClass, Loaded, Outcome, Section } from '../../../components/ui/kit';

export function TimelineSection() {
  const { api } = useProject();
  const checkpoints = useProjectData<Checkpoint[]>('checkpoints');
  const [label, setLabel] = useState('');
  const [selected, setSelected] = useState<Checkpoint | null>(null);
  const action = useAction();
  return (
    <Section title="Timeline" note="AgileForge saves the code, the memory and the plan at every milestone. You can go back to any of them.">
      <form className="mb-5 flex max-w-xl gap-2" onSubmit={(e) => { e.preventDefault(); void action.run(() => api.post('checkpoints', { label: label.trim() }), 'Checkpoint saved.').then((ok) => { if (ok) { setLabel(''); checkpoints.reload(); } }); }}>
        <input aria-label="Checkpoint name" placeholder="Name this moment" className={inputClass} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} />
        <Button type="submit" disabled={action.busy || !label.trim()} className="shrink-0">Save a checkpoint</Button>
      </form>
      <Outcome action={action} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Loaded from={checkpoints}>
          {(list) => list.length === 0 ? <Empty>The first checkpoint is saved when the project starts.</Empty> : (
            <ol className="ml-2 border-l border-[#D5D3CA]">
              {[...list].sort((a, b) => b.created_at - a.created_at).map((c, i) => (
                <li key={c.id} className="relative pl-5">
                  <span aria-hidden className={`absolute -left-[5px] top-4 h-[9px] w-[9px] rounded-full border-2 border-[#FCFCFB] ${i === 0 ? 'bg-[#E60000]' : 'bg-[#161616]'}`} />
                  <button type="button" aria-pressed={selected?.id === c.id} onClick={() => setSelected(c)} className={`w-full rounded-lg px-3 py-2 text-left ${selected?.id === c.id ? 'bg-[#F4F3EE]' : 'hover:bg-[#F4F3EE]'}`}><span className="block text-[13.5px] font-medium">{c.label}</span><span className="text-[12px] text-[#5B5B5B]">{when(c.created_at)}, {words(c.kind).toLowerCase()}, code at {c.integrated_sha.slice(0, 7)}</span></button>
                </li>
              ))}
            </ol>
          )}
        </Loaded>
        {selected && <GoBack key={selected.id} checkpoint={selected} />}
      </div>
    </Section>
  );
}

interface Preview { laterCheckpoints: number; merges: number; tasksTouched: number; documents: number; events: number }

function GoBack({ checkpoint }: { checkpoint: Checkpoint }) {
  const { api, state } = useProject();
  const preview = useResource<Preview>(() => api.get(`restart/preview?checkpointId=${encodeURIComponent(checkpoint.id)}`), checkpoint.id);
  const [typed, setTyped] = useState('');
  const action = useAction();
  const word = checkpoint.label.split(/\s+/)[0] ?? '';
  return (
    <Card className="h-fit lg:sticky lg:top-4">
      <h3 className="text-[15px] font-semibold">Go back to “{checkpoint.label}”</h3>
      <div className="my-3 text-[13px] text-[#5B5B5B]"><Loaded from={preview}>{(p) => <p>The project continues from here on a new timeline, paused. It leaves behind {p.merges} merge{p.merges === 1 ? '' : 's'}, work on {p.tasksTouched} task{p.tasksTouched === 1 ? '' : 's'} and {p.laterCheckpoints} later checkpoint{p.laterCheckpoints === 1 ? '' : 's'}. The old timeline is kept.</p>}</Loaded></div>
      <Field label={`Type “${word}” to confirm`}><input className={inputClass} value={typed} onChange={(e) => setTyped(e.target.value)} /></Field>
      <Button kind="danger" className="mt-3" disabled={action.busy || typed.trim().toLowerCase() !== word.toLowerCase()} onClick={() => void action.run(() => api.post('restart', { checkpointId: checkpoint.id, confirm: typed.trim() }), 'Restored. Press Resume when you are ready.').then(state.reload)}>{action.busy ? 'Restoring…' : 'Go back to this point'}</Button>
      <div className="mt-3"><Outcome action={action} /></div>
    </Card>
  );
}
