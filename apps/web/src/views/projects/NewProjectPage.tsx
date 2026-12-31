import React, { useState } from 'react';
import type { Daemon } from '../../api/daemon';
import { useAction } from '../../api/useResource';
import { navigate, projectHref } from '../../app/route';
import { Button, Choice, Field, inputClass, Outcome } from '../../components/ui/kit';
import { createInput, type Draft, draftProblem, emptyDraft } from './draft';
import { PathPicker } from './PathPicker';

const SOURCES = [{ id: 'greenfield', label: 'Start empty' }, { id: 'local_dir', label: 'Folder on this computer' }, { id: 'github_url', label: 'GitHub repository' }] as const;

export function NewProjectPage({ daemon }: { daemon: Daemon }) {
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [picking, setPicking] = useState<'folder' | 'file' | null>(null);
  const [tried, setTried] = useState(false);
  const action = useAction();
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const problem = draftProblem(draft);

  const create = (start: boolean) => {
    setTried(true);
    if (problem) return;
    void action.run(async () => {
      const { id } = await daemon.post<{ id: string }>('/projects', createInput(draft));
      if (start) await daemon.project(id).post('start');
      navigate(projectHref(id));
    });
  };

  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    set({ problem: text.slice(0, 200_000), ...(draft.name.trim() ? {} : { name: /^#\s+(.+)$/m.exec(text)?.[1]?.slice(0, 80) ?? file.name.replace(/\.\w+$/, '') }) });
  };

  return (
    <form className="max-w-[720px] space-y-7" onSubmit={(e) => { e.preventDefault(); create(true); }}>
      <div>
        <h1 className="text-[28px] font-semibold tracking-tight">Give the team a problem to solve</h1>
        <p className="mt-1 text-[14px] text-[#5B5B5B]">A scrum master, developers and a tester read this, agree on a design with you, then build it in sprints.</p>
      </div>
      <Field label="Project name"><input className={inputClass} value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} /></Field>
      <div>
        <Field label="Problem" hint="What it should do, who uses it, and how you will know it works.">
          <textarea className={`${inputClass} min-h-48 leading-relaxed`} value={draft.problem} onChange={(e) => set({ problem: e.target.value })} />
        </Field>
        <label className="mt-2 inline-block cursor-pointer text-[13px] font-medium underline underline-offset-2">Load it from a text file<input type="file" accept=".md,.markdown,.txt" className="sr-only" onChange={(e) => { void loadFile(e.target.files?.[0]); e.target.value = ''; }} /></label>
      </div>
      <div className="space-y-3">
        <p className="text-[13px] font-medium">Where the code lives</p>
        <Choice label="Where the code lives" value={draft.source} options={SOURCES} onChange={(source) => set({ source })} />
        {draft.source === 'greenfield' && <p className="text-[13px] text-[#5B5B5B]">A new Git repository is created inside AgileForge's own folder.</p>}
        {draft.source === 'local_dir' && (
          <>
            <Field label="Folder"><div className="flex gap-2"><input className={inputClass} value={draft.path} onChange={(e) => set({ path: e.target.value })} /><Button onClick={() => setPicking(picking === 'folder' ? null : 'folder')}>Browse</Button></div></Field>
            {picking === 'folder' && <PathPicker daemon={daemon} pick="folder" onPick={(path) => { set({ path }); setPicking(null); }} onClose={() => setPicking(null)} />}
            <label className="flex items-start gap-2 text-[13px]"><input type="checkbox" className="mt-1" checked={draft.inPlace} onChange={(e) => set({ inPlace: e.target.checked })} /><span>Work directly in this folder<span className="block text-[12px] text-[#5B5B5B]">Off: the team works on its own copy and your folder is not touched.</span></span></label>
          </>
        )}
        {draft.source === 'github_url' && <Field label="Repository address"><input className={inputClass} placeholder="https://github.com/owner/name" value={draft.url} onChange={(e) => set({ url: e.target.value })} /></Field>}
      </div>
      <div className="space-y-2">
        <p className="text-[13px] font-medium">Documents and datasets</p>
        <p className="text-[12px] text-[#5B5B5B]">Optional. Specs, notes or data files the team should read before it plans.</p>
        {draft.files.map((file) => <div key={file} className="flex items-center gap-2 text-[13px]"><code className="min-w-0 flex-1 truncate text-[12px]" title={file}>{file}</code><Button onClick={() => set({ files: draft.files.filter((f) => f !== file) })}>Remove</Button></div>)}
        <Button onClick={() => setPicking(picking === 'file' ? null : 'file')}>Add a file</Button>
        {picking === 'file' && <PathPicker daemon={daemon} pick="file" onPick={(path) => set({ files: [...new Set([...draft.files, path])] })} onClose={() => setPicking(null)} />}
      </div>
      <Field label="Constraints" hint="Optional, one per line: languages, services to avoid, rules to follow."><textarea className={`${inputClass} min-h-20`} value={draft.constraints} onChange={(e) => set({ constraints: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Budget in USD" hint="The team stops and asks when it is spent."><input className={inputClass} inputMode="decimal" placeholder="Default" value={draft.budget} onChange={(e) => set({ budget: e.target.value })} /></Field>
        <Field label="Most developers at once"><select className={inputClass} value={draft.developers} onChange={(e) => set({ developers: e.target.value })}><option value="">Decide from the work</option>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>
      </div>
      {tried && problem && <p role="alert" className="text-[13px] text-[#B00000]">{problem}</p>}
      <Outcome action={action} />
      <div className="flex gap-2 pb-10">
        <Button kind="primary" type="submit" disabled={action.busy} className="px-5 py-2.5">{action.busy ? 'Creating…' : 'Create and start the team'}</Button>
        <Button disabled={action.busy} onClick={() => create(false)} className="px-5 py-2.5">Create without starting</Button>
      </div>
    </form>
  );
}
