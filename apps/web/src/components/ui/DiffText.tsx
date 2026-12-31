import React from 'react';

/** A unified diff: added and removed lines carry their sign as well as a colour. */
export function DiffText({ text }: { text: string }) {
  if (!text.trim()) return <p className="text-[13px] text-[#5B5B5B]">No differences.</p>;
  return (
    <pre className="overflow-x-auto text-[12px] leading-5">
      {text.split('\n').map((line, i) => {
        const look = line.startsWith('@@') ? 'bg-[#F4F3EE] text-[#5B5B5B]' : /^\+(?!\+\+)/.test(line) ? 'bg-[#E7F5EC]' : /^-(?!--)/.test(line) ? 'bg-[#FDECEC]' : /^(diff|index|\+\+\+|---)/.test(line) ? 'text-[#8E8E8E]' : '';
        return <div key={i} className={`min-w-max px-2 ${look}`}>{line || ' '}</div>;
      })}
    </pre>
  );
}
