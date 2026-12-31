import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { Daemon, ProjectApi } from '../api/daemon';
import type { ProjectState } from '../api/types';
import { type Resource, useResource } from '../api/useResource';
import { useWorkspace } from '../state/WorkspaceProvider';

interface ProjectContextValue { daemon: Daemon; api: ProjectApi; state: Resource<ProjectState>; /** Rises when something in the project changed. */ tick: number }

const Context = createContext<ProjectContextValue | null>(null);

/** Everything about the open project that the workspace contract does not carry. Lives inside WorkspaceProvider: its events are what says "reload". */
export function ProjectProvider({ daemon, id, children }: { daemon: Daemon; id: string; children: React.ReactNode }) {
  const [api] = useState(() => daemon.project(id));
  const { snapshot } = useWorkspace();
  const tick = useThrottled(snapshot.version, 1500);
  const state = useResource<ProjectState>(() => api.get('state'), `${id}:${tick}`, 10_000);
  const last = useRef<ProjectState | null>(null);
  if (state.data) last.current = state.data; // between two loads the old state stays on screen
  return <Context.Provider value={{ daemon, api, tick, state: { ...state, data: state.data ?? last.current } }}>{children}</Context.Provider>;
}

/** Null in the demo, which has no daemon behind it. */
export const useProjectOrNull = () => useContext(Context);

export function useProject(): ProjectContextValue {
  const value = useContext(Context);
  if (!value) throw new Error('useProject must be used within ProjectProvider');
  return value;
}

/** A project resource that reloads when the project changes, and keeps showing the previous answer meanwhile. */
export function useProjectData<T>(path: string, everyMs = 0): Resource<T> {
  const { api, tick } = useProject();
  const resource = useResource<T>(() => api.get(path), `${path}@${tick}`, everyMs);
  const kept = useRef<{ path: string; data: T } | null>(null);
  if (resource.data) kept.current = { path, data: resource.data };
  const data = resource.data ?? (kept.current?.path === path ? kept.current.data : null);
  return { ...resource, data, loading: !data && !resource.error };
}

function useThrottled(value: number, ms: number): number {
  const [shown, setShown] = useState(value);
  const at = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const timer = setTimeout(() => { at.current = Date.now(); setShown(value); }, Math.max(0, ms - (Date.now() - at.current)));
    return () => clearTimeout(timer);
  }, [value, shown, ms]);
  return shown;
}
