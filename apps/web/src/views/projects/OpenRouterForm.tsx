import React, { useState } from 'react';
import type { Daemon } from '../../api/daemon';
import type { OpenRouterKeyCheck, SetupStatus } from '../../api/types';
import { useAction } from '../../api/useResource';
import { Button, Field, inputClass, Outcome, Tag, type Tone } from '../../components/ui/kit';

const STATE: Record<OpenRouterKeyCheck['state'], { label: string; tone: Tone }> = {
  works: { label: 'Works', tone: 'good' },
  rate_limited: { label: 'Rate limited', tone: 'warn' },
  no_credits: { label: 'Not enough credits', tone: 'warn' },
  rejected: { label: 'Refused', tone: 'bad' },
  no_answer: { label: 'No answer', tone: 'bad' },
};

/** OpenRouter: keys live in the .env file; here you choose the model, and see what each key can do with it. */
export function OpenRouterForm({ daemon, status, onDone }: { daemon: Daemon; status: SetupStatus['openrouter']; onDone: () => Promise<unknown> }) {
  const [model, setModel] = useState(status.model);
  const [checks, setChecks] = useState<OpenRouterKeyCheck[]>([]);
  const action = useAction();
  const use = () => action.run(async () => {
    setChecks([]);
    const r = await daemon.post<{ keys: OpenRouterKeyCheck[] }>('/setup/openrouter', { model: model.trim() });
    setChecks(r.keys);
    await onDone();
  }, 'OpenRouter is now first in the list.');

  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void use(); }}>
      <Field
        label="OpenRouter model"
        hint={status.keys ? `${status.keys} ${status.keys === 1 ? 'key' : 'keys'} found in the .env file. When one reaches a limit, the next one takes over.` : 'Add OPENROUTER_API_KEY=key_1,key_2 to the .env file, then reload this page.'}
      >
        <input className={inputClass} value={model} spellCheck={false} onChange={(e) => setModel(e.target.value)} />
      </Field>
      <Button type="submit" disabled={action.busy || !status.keys || !model.trim()}>{action.busy ? 'Trying each key…' : 'Use OpenRouter'}</Button>
      {checks.length > 0 && (
        <ul className="space-y-1 text-[13px]">
          {checks.map((c) => (
            <li key={c.key}>
              Key {c.key} <Tag tone={STATE[c.state].tone}>{STATE[c.state].label}</Tag>
              {c.detail && <span className="block break-words text-[12px] text-[#5B5B5B]">{c.detail}</span>}
            </li>
          ))}
        </ul>
      )}
      <Outcome action={action} />
    </form>
  );
}
