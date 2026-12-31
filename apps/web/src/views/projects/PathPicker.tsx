import React, { useState } from 'react';
import type { Daemon } from '../../api/daemon';
import { useResource } from '../../api/useResource';
import { Button, Loaded } from '../../components/ui/kit';

interface Listing { path: string; parent: string | null; git: boolean; entries: { name: string; path: string; folder: boolean }[] }

/** Browses this computer's folders (through the gateway): the agents work on real paths, which a browser's own file dialog never reveals. */
export function PathPicker({ daemon, pick, onPick, onClose }: { daemon: Daemon; pick: 'folder' | 'file'; onPick: (path: string) => void; onClose: () => void }) {
  const [at, setAt] = useState('');
  const listing = useResource(() => daemon.tool<Listing>(`folders?path=${encodeURIComponent(at)}`), `folders:${at}`);
  return (
    <div className="mt-2 rounded-xl border border-[#D5D3CA] bg-white p-3" data-testid="path-picker">
      <Loaded from={listing}>
        {(dir) => (
          <>
            <div className="mb-2 flex items-center gap-2">
              <Button disabled={!dir.parent} onClick={() => dir.parent && setAt(dir.parent)}>Up</Button>
              <code className="min-w-0 flex-1 truncate text-[12px]" title={dir.path}>{dir.path}</code>
              {pick === 'folder' && <Button kind="primary" onClick={() => onPick(dir.path)}>Use this folder</Button>}
              <Button onClick={onClose}>Close</Button>
            </div>
            {dir.git && <p className="mb-2 text-[12px] text-[#0B6B3A]">This folder is a Git repository.</p>}
            <ul className="max-h-56 overflow-y-auto text-[13px]">
              {dir.entries.filter((e) => e.folder || pick === 'file').map((e) => (
                <li key={e.path}><button type="button" onClick={() => (e.folder ? setAt(e.path) : onPick(e.path))} className="w-full truncate rounded px-2 py-1 text-left hover:bg-[#F4F3EE]">{e.folder ? `${e.name}/` : e.name}</button></li>
              ))}
              {dir.entries.length === 0 && <li className="px-2 py-1 text-[#5B5B5B]">This folder is empty.</li>}
            </ul>
          </>
        )}
      </Loaded>
      {listing.error && <div className="mt-2 flex gap-2"><Button onClick={() => setAt('')}>Go to my home folder</Button><Button onClick={onClose}>Close</Button></div>}
    </div>
  );
}
