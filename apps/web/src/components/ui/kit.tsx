import React from 'react';
import type { Action, Resource } from '../../api/useResource';

const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#161616]';

export function Button({ kind = 'plain', className = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'plain' | 'danger' }) {
  const look = {
    primary: 'bg-[#161616] text-white hover:bg-black',
    plain: 'border border-[#D5D3CA] bg-white text-[#161616] hover:bg-[#F4F3EE]',
    danger: 'border border-[#E60000]/50 bg-white text-[#B00000] hover:bg-[#E60000]/5',
  }[kind];
  return <button type="button" {...props} className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${focus} ${look} ${className}`} />;
}

export function Section({ title, note, actions, children }: { title: string; note?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[17px] font-semibold tracking-tight text-[#161616]">{title}</h2>
          {note && <p className="mt-0.5 max-w-[70ch] text-[13px] leading-relaxed text-[#5B5B5B]">{note}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export const Card = ({ className = '', ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props} className={`rounded-xl border border-[#E2E0D9] bg-white p-4 ${className}`} />;

const TONES = {
  neutral: 'bg-[#F4F3EE] text-[#5B5B5B]', good: 'bg-[#E7F5EC] text-[#0B6B3A]', warn: 'bg-[#FBF1DC] text-[#7A4F00]', bad: 'bg-[#FDECEC] text-[#B00000]', live: 'bg-[#161616] text-white',
};
export type Tone = keyof typeof TONES;
export const Tag = ({ tone = 'neutral', children }: { tone?: Tone; children: React.ReactNode }) => <span className={`inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium ${TONES[tone]}`}>{children}</span>;

export const Empty = ({ children }: { children: React.ReactNode }) => <p className="rounded-xl border border-dashed border-[#D5D3CA] px-4 py-8 text-center text-[13px] text-[#5B5B5B]">{children}</p>;

export const Problem = ({ children }: { children: React.ReactNode }) => <p role="alert" className="rounded-lg border border-[#E60000]/30 bg-[#FDECEC] px-3 py-2 text-[13px] text-[#8F0000]">{children}</p>;

/** What a button press ended in, next to the button. */
export function Outcome({ action }: { action: Action }) {
  if (action.error) return <Problem>{action.error}</Problem>;
  return action.done ? <p role="status" className="text-[13px] text-[#0B6B3A]">{action.done}</p> : null;
}

/** Loading, failed or there: renders the children only with data. */
export function Loaded<T>({ from, children }: { from: Resource<T>; children: (data: T) => React.ReactNode }) {
  if (from.data) return <>{children(from.data)}</>;
  if (from.error) return <Problem>{from.error.message}</Problem>;
  return <p role="status" className="py-6 text-[13px] text-[#5B5B5B]">Loading…</p>;
}

export function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[13px] font-medium text-[#161616]">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[12px] text-[#5B5B5B]">{hint}</span>}
    </label>
  );
}

export const inputClass = 'w-full rounded-lg border border-[#D5D3CA] bg-white px-3 py-2 text-[13px] text-[#161616] placeholder:text-[#8E8E8E] focus:border-[#161616] focus:outline-none';

export function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-[#E2E0D9] bg-white">
      <table className="w-full text-left text-[13px] [&_td]:border-t [&_td]:border-[#EDECE7] [&_td]:px-3 [&_td]:py-2 [&_td]:align-top">
        <thead><tr>{head.map((h) => <th key={h} className="px-3 py-2 text-[12px] font-medium text-[#5B5B5B]">{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Choice<T extends string>({ value, options, onChange, label }: { value: T; options: readonly { id: T; label: string }[]; onChange: (id: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-lg bg-[#F4F3EE] p-1">
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)} className={`rounded-md px-2.5 py-1 text-[12.5px] font-medium ${focus} ${o.id === value ? 'bg-white text-[#161616] shadow-sm' : 'text-[#5B5B5B] hover:text-[#161616]'}`}>{o.label}</button>
      ))}
    </div>
  );
}
