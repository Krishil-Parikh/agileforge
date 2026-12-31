import React from 'react';

const LINKS = [{ href: '#/', page: 'projects', label: 'Projects' }, { href: '#/new', page: 'new', label: 'New project' }, { href: '#/machine', page: 'machine', label: 'This machine' }] as const;

/** The frame of the pages outside a project. */
export function PageFrame({ page, children }: { page: (typeof LINKS)[number]['page']; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-[#FCFCFB] text-[#161616]">
      <header className="sticky top-0 z-40 border-b border-[#E7E6DF] bg-[#FCFCFB]/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1080px] items-center gap-8 px-6">
          <a href="#/" className="flex items-center gap-2 text-[15px] font-semibold tracking-tight"><span aria-hidden className="text-[#E60000]">◆</span>AgileForge</a>
          <nav aria-label="Pages" className="flex gap-1">
            {LINKS.map((l) => <a key={l.page} href={l.href} aria-current={l.page === page ? 'page' : undefined} className={`rounded-md px-3 py-1.5 text-[13px] font-medium ${l.page === page ? 'bg-[#161616] text-white' : 'text-[#5B5B5B] hover:text-[#161616]'}`}>{l.label}</a>)}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-[1080px] px-6 py-10">{children}</main>
    </div>
  );
}
