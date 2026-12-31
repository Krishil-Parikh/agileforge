import React, { useState } from 'react';
import type { DocumentView } from '../../../api/types';
import { useAction, useResource } from '../../../api/useResource';
import { useProject, useProjectData } from '../../../app/ProjectContext';
import { navigate, projectHref } from '../../../app/route';
import { DiffText } from '../../../components/ui/DiffText';
import { Markdown } from '../../../components/ui/Markdown';
import { when } from '../../../components/ui/format';
import { Button, Card, Choice, Empty, inputClass, Loaded, Outcome, Section, Tag } from '../../../components/ui/kit';

const DOCS = [{ id: 'prd', label: 'Requirements' }, { id: 'ta', label: 'Technical approach' }, { id: 'design', label: 'Design' }] as const;
type Kind = (typeof DOCS)[number]['id'];

export function DocumentsSection({ item }: { item: string }) {
  const { api } = useProject();
  const kind: Kind = DOCS.some((d) => d.id === item) ? (item as Kind) : 'prd';
  return (
    <Section title="Documents" note="The team writes these from the kickoff and builds from them. Comment on a section and ask for changes, or edit the text yourself." actions={<Choice label="Document" value={kind} options={DOCS} onChange={(id) => navigate(projectHref(api.id, 'workbench', 'documents', id))} />}>
      <Studio key={kind} kind={kind} />
    </Section>
  );
}

const describe = (x: unknown): string => (typeof x === 'string' ? x : typeof (x as { message?: unknown })?.message === 'string' ? (x as { message: string }).message : JSON.stringify(x));

function Studio({ kind }: { kind: Kind }) {
  const { api, state } = useProject();
  const doc = useProjectData<DocumentView>(`documents/${kind}`);
  const [draft, setDraft] = useState<string | null>(null);
  const [section, setSection] = useState('');
  const [text, setText] = useState('');
  const [compare, setCompare] = useState<number | null>(null);
  const action = useAction();
  const review = (body: Record<string, unknown>, done?: string) => action.run(() => api.post(`documents/${kind}/review`, body), done).then((ok) => { if (ok) { doc.reload(); state.reload(); } return ok; });
  /** What is typed goes along as a comment, so nobody has to press two buttons. */
  const askForChanges = async () => {
    const note = text.trim();
    if (note && !(await review({ action: 'comment', section, text: note }))) return;
    setText('');
    await review({ action: 'request-changes', text: note || 'Please address the open comments.' }, 'The authors will revise it.');
  };
  const diff = useResource<{ diff: string[] }>(compare === null || !doc.data ? null : () => api.get(`documents/${kind}?diffA=${compare}&diffB=${doc.data!.version}`), `${kind}:${compare}:${doc.data?.version}`);

  if (doc.error && !doc.data) return <Empty>This document has not been written yet. The team drafts it after the kickoff.</Empty>;
  return (
    <Loaded from={doc}>
      {(d) => {
        const problems = [...d.consistency, ...d.mermaid.problems].map(describe);
        return (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <Card className="p-6">
              {draft !== null ? (
                <>
                  <textarea aria-label="Document text" className={`${inputClass} min-h-[60vh] font-mono text-[12.5px] leading-5`} value={draft} onChange={(e) => setDraft(e.target.value)} />
                  <div className="mt-3 flex gap-2"><Button kind="primary" disabled={action.busy || !draft.trim()} onClick={() => void review({ action: 'edit', content: draft }, 'Saved as a new version.').then((ok) => { if (ok) setDraft(null); })}>Save new version</Button><Button onClick={() => setDraft(null)}>Discard edits</Button></div>
                </>
              ) : compare !== null ? <Loaded from={diff}>{(x) => <DiffText text={x.diff.join('\n')} />}</Loaded> : <Markdown text={d.content} />}
            </Card>
            <div className="space-y-5">
              <div>
                <div className="mb-3 flex items-center gap-2 text-[13px]"><Tag tone={d.approved ? 'good' : 'warn'}>{d.approved ? 'Approved' : 'Not approved'}</Tag><span>Version {d.version}</span></div>
                <div className="flex flex-wrap gap-2">
                  {d.approved
                    ? <Button disabled={action.busy} onClick={() => void review({ action: 'unapprove' }, 'Open for changes again.')}>Reopen</Button>
                    : <><Button kind="primary" disabled={action.busy} onClick={() => void review({ action: 'approve' }, 'Approved.')}>Approve</Button><Button disabled={draft !== null} onClick={() => { setCompare(null); setDraft(d.content); }}>Edit</Button></>}
                </div>
                {d.version > 1 && <label className="mt-3 block text-[13px]">Compare with <select className="rounded border border-[#D5D3CA] bg-white px-1 py-0.5" value={compare ?? ''} onChange={(e) => setCompare(e.target.value ? Number(e.target.value) : null)}><option value="">nothing</option>{Array.from({ length: d.version - 1 }, (_, i) => <option key={i} value={i + 1}>version {i + 1}</option>)}</select></label>}
              </div>
              {problems.length > 0 && <div><h3 className="mb-1 text-[13px] font-semibold">Checks found {problems.length}</h3><ul className="list-disc space-y-1 pl-5 text-[12.5px] text-[#7A4F00]">{problems.map((p, i) => <li key={i} className="break-words">{p}</li>)}</ul></div>}
              <div className="space-y-2">
                <h3 className="text-[13px] font-semibold">Comments</h3>
                {d.comments.map((c) => (
                  <div key={c.id} className="rounded-lg border border-[#E2E0D9] p-2.5 text-[13px]">
                    <p className="text-[12px] text-[#5B5B5B]">{c.section || 'Whole document'}, {when(c.ts)}</p><p className="my-1">{c.text}</p>
                    {c.resolved ? <Tag tone="good">Resolved</Tag> : <Button disabled={action.busy} onClick={() => void review({ action: 'resolve', id: c.id }, 'Resolved.')}>Mark resolved</Button>}
                  </div>
                ))}
                <select aria-label="Section" className={inputClass} value={section} onChange={(e) => setSection(e.target.value)}><option value="">Whole document</option>{[...d.content.matchAll(/^#{2,3} (.+)$/gm)].map((m, i) => <option key={i} value={m[1]}>{m[1]}</option>)}</select>
                <textarea aria-label="Comment" placeholder="What should change?" className={`${inputClass} min-h-20`} value={text} onChange={(e) => setText(e.target.value)} />
                <div className="flex flex-wrap gap-2">
                  <Button disabled={action.busy || !text.trim()} onClick={() => void review({ action: 'comment', section, text: text.trim() }, 'Comment added.').then((ok) => { if (ok) setText(''); })}>Add comment</Button>
                  <Button disabled={action.busy || (!text.trim() && !d.comments.some((c) => !c.resolved))} onClick={() => void askForChanges()}>Ask for changes</Button>
                </div>
              </div>
              <Outcome action={action} />
            </div>
          </div>
        );
      }}
    </Loaded>
  );
}
