import React, { useState } from 'react';
import type { Daemon } from '../../api/daemon';
import type { EnvReport, SetupStatus } from '../../api/types';
import { useAction, useResource } from '../../api/useResource';
import { words } from '../../components/ui/format';
import { Button, Field, inputClass, Loaded, Outcome, Section, Table, Tag, type Tone } from '../../components/ui/kit';
import { OpenRouterForm } from './OpenRouterForm';

const TONE: Record<string, Tone> = { ok: 'good', missing: 'bad', outdated: 'warn', degraded: 'warn', optional: 'neutral' };

/** Models and tools: what this computer can offer the team, and the first-run setup. */
export function MachinePage({ daemon }: { daemon: Daemon }) {
  const [scan, setScan] = useState(0);
  const env = useResource(() => daemon.get<EnvReport>(`/env${scan ? '?fresh=1' : ''}`), `env:${scan}`);
  const setup = useResource(() => daemon.get<SetupStatus>('/setup/status'), 'setup');
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const gemini = useAction();
  const ollama = useAction();
  const service = useAction();
  const refresh = () => { setup.reload(); setScan((n) => n + 1); };
  const restart = () => daemon.tool('restart', {});

  return (
    <>
      <h1 className="mb-8 text-[28px] font-semibold tracking-tight">This machine</h1>
      <Section title="Models" note="The team thinks with these, tried in this order. Changing them restarts the background service; running agents continue afterwards.">
        <Loaded from={setup}>
          {(s) => (
            <div className="grid gap-6 md:grid-cols-2">
              <div>
                <ol className="mb-4 list-decimal space-y-1 pl-5 text-[13px]">{s.chain.map((m) => <li key={m}><code className="text-[12px]">{m}</code></li>)}</ol>
                <p className="text-[12px] text-[#5B5B5B]">Settings are kept in <code>{s.home}</code>.</p>
                <div className="mt-4 space-y-2"><Button disabled={service.busy} onClick={() => void service.run(restart, 'The background service restarted.').then(refresh)}>{service.busy ? 'Restarting…' : 'Restart the background service'}</Button><Outcome action={service} /></div>
              </div>
              <div className="space-y-6">
                <OpenRouterForm daemon={daemon} status={s.openrouter} onDone={async () => { await restart(); refresh(); }} />
                <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void gemini.run(async () => { await daemon.post('/setup/gemini', key.trim() ? { key: key.trim() } : {}); setKey(''); await restart(); }, 'Gemini is ready.').then(refresh); }}>
                  <Field label="Google Gemini key" hint={s.gemini.present ? 'A key is saved. Enter another one to replace it.' : 'Checked with Google, then stored on this computer only.'}><input type="password" autoComplete="off" className={inputClass} value={key} onChange={(e) => setKey(e.target.value)} /></Field>
                  <Button type="submit" disabled={gemini.busy || (!key.trim() && !s.gemini.present)}>{gemini.busy ? 'Checking…' : 'Use Gemini'}</Button>
                  <Outcome action={gemini} />
                </form>
                <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void ollama.run(async () => { await daemon.post('/setup/ollama', model ? { model } : {}); await restart(); }, 'Ollama is ready.').then(refresh); }}>
                  <Field label="Local Ollama model" hint={s.ollama ? undefined : 'Ollama is not running on this computer.'}>
                    <select className={inputClass} disabled={!s.ollama} value={model} onChange={(e) => setModel(e.target.value)}><option value="">Best installed model</option>{(s.ollama ?? []).map((m) => <option key={m} value={m} disabled={s.ollamaNoTools.includes(m)}>{m}{s.ollamaNoTools.includes(m) ? ' (cannot use tools)' : ''}</option>)}</select>
                  </Field>
                  <Button type="submit" disabled={ollama.busy || !s.ollama?.length}>Use Ollama</Button>
                  <Outcome action={ollama} />
                </form>
              </div>
            </div>
          )}
        </Loaded>
      </Section>
      <Section title="Tools" note="What the agents can run here." actions={<Button onClick={() => setScan((n) => n + 1)}>Check again</Button>}>
        <Loaded from={env}>
          {(e) => (
            <>
              <p className="mb-3 text-[13px] text-[#5B5B5B]">{e.os} {e.arch}, {e.cpus} processors, {e.ramGb} GB memory{e.diskFreeGb === null ? '' : `, ${e.diskFreeGb} GB disk free`}, {e.shell}</p>
              <Table head={['Tool', 'Needed', 'Found', 'State']}>
                {e.checks.map((c) => <tr key={c.id}><td className="font-medium">{c.label}{c.detail && <span className="block text-[12px] font-normal text-[#5B5B5B]">{c.detail}</span>}</td><td>{c.needed}</td><td>{c.version ?? 'Not found'}</td><td><Tag tone={TONE[c.status] ?? 'neutral'}>{words(c.status)}</Tag></td></tr>)}
              </Table>
              {e.degradedModes.length > 0 && <p className="mt-3 text-[13px] text-[#7A4F00]">Working without: {e.degradedModes.map((m) => words(m.replace(/^no_/, '')).toLowerCase()).join(', ')}.</p>}
              <h3 className="mb-2 mt-6 text-[14px] font-semibold">Model providers</h3>
              <Table head={['Provider', 'State', 'Models']}>{e.llm.providers.map((p) => <tr key={p.id}><td className="font-medium">{p.id}</td><td><Tag tone={p.available ? 'good' : 'neutral'}>{p.available ? 'Available' : 'Not set up'}</Tag></td><td className="text-[12px] text-[#5B5B5B]">{p.models.slice(0, 6).join(', ') || 'None'}</td></tr>)}</Table>
              <p className="mt-2 text-[12px] text-[#5B5B5B]">Search over documents uses {e.llm.embedder.model ?? 'keywords only'}{e.llm.embedder.reason ? ` (${e.llm.embedder.reason})` : ''}.</p>
            </>
          )}
        </Loaded>
      </Section>
    </>
  );
}
