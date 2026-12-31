import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Daemon } from '../../api/daemon';
import { OpenRouterForm } from './OpenRouterForm';

it('tries the chosen model and shows what each key can do', async () => {
  const post = vi.fn(async () => ({ keys: [{ key: 1, state: 'works' }, { key: 2, state: 'no_credits', detail: 'Insufficient credits.' }] }));
  const onDone = vi.fn(async () => undefined);
  render(<OpenRouterForm daemon={{ post } as unknown as Daemon} status={{ keys: 2, model: 'a/b' }} onDone={onDone} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'google/gemma-4-31b-it:free' } });
  fireEvent.click(screen.getByRole('button', { name: 'Use OpenRouter' }));
  expect(await screen.findByText('Works')).toBeTruthy();
  expect(screen.getByText('Not enough credits')).toBeTruthy();
  expect(post).toHaveBeenCalledWith('/setup/openrouter', { model: 'google/gemma-4-31b-it:free' });
  expect(onDone).toHaveBeenCalled();
});

it('says where to put the keys when there are none', () => {
  render(<OpenRouterForm daemon={{} as Daemon} status={{ keys: 0, model: 'a/b' }} onDone={async () => undefined} />);
  expect(screen.getByText(/OPENROUTER_API_KEY=key_1,key_2/)).toBeTruthy();
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
});
